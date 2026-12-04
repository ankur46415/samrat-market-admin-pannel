import { db } from "@/lib/firebase"

import { generateOnlineBillNo } from "@/lib/features/sales/bill-no"
import {
  DRAFT_BILLING_BLOCKED_MESSAGE,
  deductDraftStockByBarcode,
  findDraftProductSnap,
  isDraftBillableStatus,
} from "@/lib/features/inventory/services/draft_product_service"

import {
  barcodeQueryValues,
  firestoreNumber,
  getBarcodeLookupCandidates,
  normalizeScannedBarcode,
  findCachedProductByBarcode,
  barcodesLooseMatch,
  liveSessionItemQuantity,
  type BarcodeProductRef,
} from "@/lib/stock"
import { loadProductCache, lookupProductFromIdb } from "@/lib/offline/product-cache"

import {
  clampDiscountPercent,
  discountedUnitPrice,
  lineDiscountSaved,
  lineItemAmount,
  mrpLineSaved,
  billingLineFromCatalog,
} from "@/lib/billing/line-discount"

import {
  addDoc,
  collection,
  doc,
  getDoc,
  getDocFromServer,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  limit,
  Timestamp,
  increment,
  serverTimestamp,
} from "firebase/firestore"

import { applyGlobalDashboardStatsIncrement } from "@/lib/features/dashboard/services/dashboard_aggregate_service"

import type { DocumentReference } from "firebase/firestore"

import { accountScopedKey, col } from "@/lib/account-mode"
import { roundMoney } from "@/lib/features/loose-items/calculations"
import type { LooseBillingLine } from "@/lib/features/loose-items/models"
import { commitLooseLinesAfterSale } from "@/lib/features/loose-items/service"

export interface LiveBillingSession {
  sessionId: string
  createdAt?: Date
  status: string
  cashierId?: string
}

export interface LiveBillingLineItem {
  barcode: string
  name: string
  price: number
  quantity: number
  discountPercent?: number
  mrp?: number
  productId?: string
  isLoose?: boolean
  looseProductId?: string
  looseLineKey?: string
  weightGrams?: number
  weightKg?: number
  unit?: string
  ratePerKg?: number
  gstPercent?: number
  amount?: number
}

export interface BillingProductCandidate {
  productId: string
  barcode: string
  name: string
  price: number
  mrp?: number
  discountPercent?: number
  stock: number
  unit?: string
}

export interface CheckoutCustomerInfo {
  customerId?: string
  customerName?: string
  customerPhone?: string
}

export interface CompleteSessionResult {
  completedItems: number
  salesWritten: number
  billNo?: string
  saleId?: string
}

export const ADMIN_SCAN_SESSION_STORAGE_KEY =
  "samrat_admin_scan_session_id"

function scanSessionStorageKey(): string {
  return accountScopedKey(ADMIN_SCAN_SESSION_STORAGE_KEY)
}

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      setTimeout(() => reject(new Error(label)), ms)
    }),
  ])
}

let scannerSessionCreatePromise: Promise<string> | null = null

export function clearAdminScanSessionStorage(): void {
  if (typeof window !== "undefined") {
    sessionStorage.removeItem(scanSessionStorageKey())
  }
}

async function billNoAlreadyExists(billNo: string): Promise<boolean> {
  try {
    const snap = await getDocs(
      query(
        collection(db, col("sales")),
        where("billNo", "==", billNo),
        limit(1)
      )
    )

    return !snap.empty
  } catch {
    return false
  }
}

async function resolveUniqueBillNo(preferred: string): Promise<string> {
  if (!(await billNoAlreadyExists(preferred))) {
    return preferred
  }

  for (let n = 2; n <= 9; n++) {
    const candidate = `${preferred}-${n}`

    if (!(await billNoAlreadyExists(candidate))) {
      return candidate
    }
  }

  return `${preferred}-${Date.now().toString(36).toUpperCase()}`
}

async function deductStockForLineItem(
  itemPayload: LiveBillingLineItem
): Promise<void> {
  try {
    let productDoc: any = null

    if (itemPayload.productId) {
      const directRef = doc(
        db,
        col("products"),
        itemPayload.productId
      )
      const directSnap = await getDoc(directRef)
      if (directSnap.exists()) {
        productDoc = directSnap
      }
    }

    if (!productDoc && itemPayload.mrp != null && itemPayload.mrp > 0) {
      const barcodeClean =
        normalizeScannedBarcode(itemPayload.barcode) || itemPayload.barcode.trim()
      const mrpQuery = query(
        collection(db, col("products")),
        where("barcode", "==", barcodeClean)
      )
      const snap = await getDocs(mrpQuery)
      const matching = snap.docs.find(
        (d) => firestoreNumber((d.data() as Record<string, unknown>).mrp, 0) === itemPayload.mrp
      )
      if (matching) {
        productDoc = matching
      }
    }

    if (!productDoc) {
      const barcodeClean =
        normalizeScannedBarcode(itemPayload.barcode) || itemPayload.barcode.trim()
      const productQuery = query(
        collection(db, col("products")),
        where("barcode", "==", barcodeClean)
      )
      const productSnap = await getDocs(productQuery)
      if (productSnap.docs.length === 1) {
        productDoc = productSnap.docs[0]
      }
    }

    if (!productDoc) {
      const directRef = doc(
        db,
        col("products"),
        itemPayload.barcode
      )

      const directSnap = await getDoc(directRef)

      if (directSnap.exists()) {
        productDoc = directSnap
      }
    }

    if (!productDoc) {
      const deductedFromDraft = await deductDraftStockByBarcode(
        db,
        itemPayload.barcode,
        itemPayload.quantity
      )
      if (!deductedFromDraft) {
        console.warn(
          `[StockDeduct] Product NOT FOUND for barcode: "${itemPayload.barcode}". Stock not deducted.`
        )
      }
      return
    }

    const productId = productDoc.id

    const productData =
      productDoc.data() as Record<string, unknown>

    const batchesCol = collection(
      db,
      col("products"),
      productId,
      "batches"
    )

    const batchesSnap = await getDocs(batchesCol)

    const batchesList = batchesSnap.docs
      .map((d) => {
        const bd = d.data() as Record<string, unknown>

        let expiryDate = new Date()

        if (
          bd.expiryDate &&
          typeof (bd.expiryDate as { toDate?: () => Date }).toDate ===
            "function"
        ) {
          expiryDate = (
            bd.expiryDate as { toDate: () => Date }
          ).toDate()
        } else if (bd.expiryDate) {
          expiryDate = new Date(String(bd.expiryDate))
        }

        return {
          id: d.id,
          ref: d.ref,
          quantity: Number(bd.quantity ?? 0),
          expiryDate,
        }
      })
      .sort(
        (a, b) =>
          a.expiryDate.getTime() - b.expiryDate.getTime()
      )

    let remainingQtyToDeduct = itemPayload.quantity

    for (const batch of batchesList) {
      if (remainingQtyToDeduct <= 0) break

      if (batch.quantity <= remainingQtyToDeduct) {
        remainingQtyToDeduct -= batch.quantity

        await updateDoc(batch.ref, {
          quantity: 0,
        })
      } else {
        const nextQty =
          batch.quantity - remainingQtyToDeduct

        remainingQtyToDeduct = 0

        await updateDoc(batch.ref, {
          quantity: nextQty,
        })
      }
    }

    const currentStock = firestoreNumber(
      productData.stock,
      0
    )

    const newStock = Math.max(
      0,
      currentStock - itemPayload.quantity
    )

    await updateDoc(productDoc.ref, {
      stock: newStock,
      updatedAt: Timestamp.now(),
    })
  } catch (stockErr) {
    console.error(
      `Failed to deduct stock for barcode ${itemPayload.barcode}:`,
      stockErr
    )
  }
}

/**
 * Write a sales invoice and deduct stock.
 * Used by live complete and offline sync.
 */
export async function writeSaleFromLineItems(input: {
  sessionId: string
  lineItems: LiveBillingLineItem[]
  customer?: CheckoutCustomerInfo
  source?: string
  billNo?: string
  paymentMethod?: "cash" | "upi"
}): Promise<CompleteSessionResult> {
  const soldAt = new Date().toISOString()

  const resolvedCustomer =
    await ensureCustomerForBilling(input.customer)

  const customerPhone =
    resolvedCustomer?.customerPhone?.trim() ||
    input.customer?.customerPhone?.trim() ||
    "NA"

  let salesWritten = 0
  let billNo: string | undefined
  let saleId: string | undefined

  if (input.lineItems.length > 0) {
    billNo = await resolveUniqueBillNo(
      input.billNo ||
        generateOnlineBillNo(input.sessionId)
    )

    const looseBaseAmount = (item: LiveBillingLineItem) =>
      item.amount != null && item.price === item.ratePerKg && item.quantity === item.weightKg
        ? item.amount
        : roundMoney(item.price * item.quantity)

    const lineTotalForItem = (item: LiveBillingLineItem) => {
      if (item.isLoose) {
        return roundMoney(
          looseBaseAmount(item) * (1 - clampDiscountPercent(item.discountPercent ?? 0) / 100)
        )
      }
      return lineItemAmount(item.quantity, item.price, item.discountPercent ?? 0)
    }

    const subtotal = roundMoney(
      input.lineItems.reduce(
        (sum, item) =>
          sum + (item.isLoose ? looseBaseAmount(item) : item.price * item.quantity),
        0
      )
    )

    const totalDiscount = roundMoney(
      input.lineItems.reduce(
        (sum, item) =>
          sum +
          (item.isLoose
            ? looseBaseAmount(item) - lineTotalForItem(item)
            : lineDiscountSaved(
                item.quantity,
                item.price,
                item.discountPercent ?? 0
              )),
        0
      )
    )

    const total = roundMoney(
      input.lineItems.reduce((sum, item) => sum + lineTotalForItem(item), 0)
    )

    const salePayload: Record<string, unknown> = {
      billNo,
      sessionId: input.sessionId,

      items: input.lineItems.map((item) => {
        if (item.isLoose) {
          const disc = clampDiscountPercent(item.discountPercent ?? 0)
          const unitRate = roundMoney(item.price * (1 - disc / 100))
          return {
            productId: item.looseProductId || item.barcode,
            productName: item.name,
            quantity: item.weightKg ?? item.quantity,
            price: unitRate,
            total: lineTotalForItem(item),
            unit: item.unit || "kg",
            isLoose: true,
            barcode: item.barcode,
            ...(item.looseProductId ? { looseProductId: item.looseProductId } : {}),
            ...(item.looseLineKey ? { looseLineKey: item.looseLineKey } : {}),
            ...(item.weightGrams != null ? { weightGrams: item.weightGrams } : {}),
            ...(item.weightKg != null ? { weightKg: item.weightKg } : {}),
            ...(item.ratePerKg != null ? { ratePerKg: item.ratePerKg } : {}),
            ...(item.gstPercent != null ? { gstPercent: item.gstPercent } : {}),
            ...(disc > 0 ? { discountPercent: disc } : {}),
          }
        }

        const unitPrice = discountedUnitPrice(
          item.price,
          item.discountPercent ?? 0
        )

        return {
          productId: item.barcode,
          productName: item.name,
          quantity: item.quantity,
          price: unitPrice,
          total: lineItemAmount(
            item.quantity,
            item.price,
            item.discountPercent ?? 0
          ),
          ...(item.discountPercent
            ? {
                discountPercent:
                  item.discountPercent,
              }
            : {}),
          ...(item.mrp && item.mrp > 0
            ? {
                mrp: item.mrp,
              }
            : {}),
        }
      }),

      subtotal,
      discount: totalDiscount,

      mrpSavings: input.lineItems.reduce(
        (sum, item) =>
          sum +
          mrpLineSaved(
            item.quantity,
            item.mrp ?? 0,
            item.price,
            item.discountPercent ?? 0
          ),
        0
      ),

      tax: 0,
      total,

      paymentMethod:
        input.paymentMethod === "upi"
          ? "upi"
          : "cash",

      amountPaid: total,
      change: 0,

      soldAt,
      createdAt: Timestamp.now(),

      source: input.source || "admin_billing",

      customerPhone,

      ...(resolvedCustomer?.customerId
        ? {
            customerId:
              resolvedCustomer.customerId,
          }
        : {}),

      ...(resolvedCustomer?.customerName
        ? {
            customerName:
              resolvedCustomer.customerName,
          }
        : {}),
    }

    const saleRef = await addDoc(
      collection(db, col("sales")),
      salePayload
    )

    await setDoc(
      saleRef,
      {
        id: saleRef.id,
      },
      {
        merge: true,
      }
    )

    saleId = saleRef.id
    salesWritten = 1

    const looseLines: LooseBillingLine[] = []
    for (const item of input.lineItems) {
      if (item.isLoose && item.looseProductId) {
        const weightKg = item.weightKg ?? item.quantity
        const weightGrams = item.weightGrams ?? Math.round(weightKg * 1000)
        looseLines.push({
          lineKey: item.looseLineKey || `${item.looseProductId}_${weightGrams}_${Date.now().toString(36)}`,
          productId: item.looseProductId,
          productName: item.name,
          barcode: item.barcode,
          weightGrams,
          weightKg,
          unit: "kg",
          ratePerKg: item.ratePerKg ?? item.price,
          amount: lineTotalForItem(item),
          gstPercent: item.gstPercent ?? 0,
        })
        continue
      }
      await deductStockForLineItem(item)
    }

    if (looseLines.length > 0) {
      try {
        await commitLooseLinesAfterSale({ saleId: saleRef.id, lines: looseLines })
      } catch (looseErr) {
        console.error("Failed to deduct loose stock after sale:", looseErr)
      }
    }
  }

  return {
    completedItems: input.lineItems.length,
    salesWritten,
    billNo,
    saleId,
  }
}

/**
 * Reuse one active scanner session per browser tab.
 */
function normalizeBillingPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "")

  if (digits.length >= 10) {
    return digits.slice(-10)
  }

  return ""
}

/**
 * Find or create a customers/{id} doc with name + phone only.
 */
async function ensureCustomerForBilling(
  customer?: CheckoutCustomerInfo
): Promise<CheckoutCustomerInfo | undefined> {
  const phone = normalizeBillingPhone(
    customer?.customerPhone || ""
  )

  if (!phone) {
    return customer
  }

  if (customer?.customerId) {
    const existing = await getDoc(
      doc(
        db,
        col("customers"),
        customer.customerId
      )
    )

    if (existing.exists()) {
      const data =
        existing.data() as Record<string, unknown>

      return {
        customerId: existing.id,
        customerName:
          String(
            data.name ??
              customer.customerName ??
              ""
          ).trim() ||
          customer.customerName,
        customerPhone: String(
          data.phone ?? phone
        ),
      }
    }
  }

  const byPhone = await getDocs(
    query(
      collection(db, col("customers")),
      where("phone", "==", phone),
      limit(1)
    )
  )

  if (!byPhone.empty) {
    const found = byPhone.docs[0]

    const data =
      found.data() as Record<string, unknown>

    return {
      customerId: found.id,
      customerName:
        String(
          data.name ??
            customer?.customerName ??
            ""
        ).trim() ||
        customer?.customerName,
      customerPhone: String(
        data.phone ?? phone
      ),
    }
  }

  const name = (
    customer?.customerName || ""
  ).trim()

  if (!name) {
    return {
      ...customer,
      customerPhone: phone,
    }
  }

  const docRef = await addDoc(
    collection(db, col("customers")),
    {
      name,
      phone,
      balance: 0,
      totalPurchases: 0,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    }
  )

  return {
    customerId: docRef.id,
    customerName: name,
    customerPhone: phone,
  }
}

/**
 * Reuse one active scanner session per browser tab.
 */
export async function getOrCreateScannerBillingSession(
  cashierLabel?: string
): Promise<string> {
  if (typeof window !== "undefined") {
    const stored = sessionStorage.getItem(
      scanSessionStorageKey()
    )

    if (stored) {
      try {
        const snap = await withTimeout(
          getDoc(doc(db, col("live_sessions"), stored)),
          8000,
          "session-verify-timeout"
        )

        if (
          snap.exists() &&
          String(snap.data()?.status ?? "") === "active"
        ) {
          return stored
        }
      } catch {
        // Slow network or stale id — create a fresh session below.
      }

      sessionStorage.removeItem(scanSessionStorageKey())
    }
  }

  if (!scannerSessionCreatePromise) {
    scannerSessionCreatePromise =
      createScannerBillingSession(
        cashierLabel
      ).finally(() => {
        scannerSessionCreatePromise = null
      })
  }

  const id = await scannerSessionCreatePromise

  if (typeof window !== "undefined") {
    sessionStorage.setItem(
      scanSessionStorageKey(),
      id
    )
  }

  return id
}

/**
 * Start a fresh scanner session.
 */
export async function forceNewScannerBillingSession(
  cashierLabel?: string
): Promise<string> {
  clearAdminScanSessionStorage()

  return createScannerBillingSession(
    cashierLabel
  )
}

/**
 * Complete a live session by writing one consolidated
 * invoice into sales and updating live session status.
 */
export async function completeLiveBillingSession(
  sessionId: string,
  customer?: CheckoutCustomerInfo,
  paymentMethod?: "cash" | "upi"
): Promise<CompleteSessionResult> {
  const liveSessionRef = doc(
    db,
    col("live_sessions"),
    sessionId
  )

  const liveSnap = await getDoc(
    liveSessionRef
  )

  if (!liveSnap.exists()) {
    throw new Error(
      `Live session not found: ${sessionId}`
    )
  }

  const liveData =
    liveSnap.data() as Record<string, unknown>

  /*
   * Idempotency:
   * If a sale was already created for this session,
   * don't create another sale.
   */
  const existingSaleId = String(
    liveData.saleId ?? ""
  ).trim()

  if (existingSaleId) {
    const saleSnap = await getDoc(
      doc(
        db,
        col("sales"),
        existingSaleId
      )
    )

    const savedTotal = saleSnap.exists()
      ? firestoreNumber(
          saleSnap.data()?.total,
          0
        )
      : 0

    if (
      liveData.globalStatsApplied !== true &&
      savedTotal > 0
    ) {
      try {
        await applyGlobalDashboardStatsIncrement(
          sessionId,
          savedTotal
        )
      } catch (aggregateErr) {
        console.error(
          "[DashboardAggregate] Bill already saved; global stats increment retry failed — reconcile later:",
          aggregateErr
        )
      }
    }

    return {
      completedItems: 0,
      salesWritten: 0,
      billNo:
        typeof liveData.billNo === "string"
          ? liveData.billNo
          : undefined,
      saleId: existingSaleId,
    }
  }

  /*
   * Required read for completing the active bill.
   * This is the live session's item collection.
   */
  const itemsCol = collection(
    db,
    col("live_sessions"),
    sessionId,
    "items"
  )

  const itemsSnap = await getDocs(itemsCol)

  const lineItems: LiveBillingLineItem[] = []

  for (const itemDoc of itemsSnap.docs) {
    const itemData =
      itemDoc.data() as Record<string, unknown>

    const barcode = String(
      itemData.barcode ?? itemDoc.id
    )

    const basePrice = firestoreNumber(
      itemData.price,
      0
    )

    const discountPercent =
      clampDiscountPercent(
        firestoreNumber(
          itemData.discountPercent,
          0
        )
      )

    const mrpRaw = firestoreNumber(
      itemData.mrp,
      0
    )

    const productId = typeof itemData.productId === "string" && itemData.productId.trim()
      ? itemData.productId.trim()
      : undefined
    const isLoose = itemData.isLoose === true
    const looseProductId =
      typeof itemData.looseProductId === "string" && itemData.looseProductId.trim()
        ? itemData.looseProductId.trim()
        : undefined
    const looseLineKey =
      typeof itemData.looseLineKey === "string" && itemData.looseLineKey.trim()
        ? itemData.looseLineKey.trim()
        : undefined
    const weightGrams = firestoreNumber(itemData.weightGrams, 0)
    const weightKg = firestoreNumber(itemData.weightKg, 0)
    const ratePerKg = firestoreNumber(itemData.ratePerKg, 0)
    const gstPercent = firestoreNumber(itemData.gstPercent, NaN)
    const amount = firestoreNumber(itemData.amount, NaN)
    const unit = typeof itemData.unit === "string" && itemData.unit.trim() ? itemData.unit.trim() : undefined

    lineItems.push({
      barcode,
      name: String(
        itemData.name ?? ""
      ).trim(),
      price: basePrice,
      quantity:
        liveSessionItemQuantity(itemData),
      discountPercent,
      ...(mrpRaw > 0
        ? {
            mrp: mrpRaw,
          }
        : {}),
      ...(productId ? { productId } : {}),
      ...(isLoose
        ? {
            isLoose: true,
            ...(looseProductId ? { looseProductId } : {}),
            ...(looseLineKey ? { looseLineKey } : {}),
            ...(weightGrams > 0 ? { weightGrams } : {}),
            ...(weightKg > 0 ? { weightKg } : {}),
            ...(ratePerKg > 0 ? { ratePerKg } : {}),
            ...(Number.isFinite(gstPercent) ? { gstPercent } : {}),
            ...(Number.isFinite(amount) ? { amount } : {}),
            ...(unit ? { unit } : { unit: "kg" }),
          }
        : {}),
    })
  }

  const result =
    await writeSaleFromLineItems({
      sessionId,
      lineItems,
      customer,
      source: "admin_billing",
      paymentMethod,
    })

  /*
   * Save sale ID on the live session so retries
   * cannot create another sale.
   */
  try {
    await updateDoc(liveSessionRef, {
      status: "completed",
      sessionId:
        (liveData.sessionId as string) ||
        sessionId,

      customerPhone:
        customer?.customerPhone?.trim() ||
        "NA",

      ...(customer?.customerId
        ? {
            customerId:
              customer.customerId,
          }
        : {}),

      ...(customer?.customerName
        ? {
            customerName:
              customer.customerName,
          }
        : {}),

      ...(customer?.customerPhone
        ? {
            customerPhone:
              customer.customerPhone,
          }
        : {}),

      ...(result.saleId
        ? {
            saleId: result.saleId,
          }
        : {}),

      ...(result.billNo
        ? {
            billNo: result.billNo,
          }
        : {}),
    })
  } catch (sessionErr) {
    console.error(
      "Sale written but session status/update failed:",
      sessionErr
    )
  }

  /*
   * Update dashboard aggregate using the exact same
   * total that was written to the sales document.
   *
   * The aggregate service has session-level idempotency.
   */
  if (result.saleId && result.salesWritten > 0) {
    try {
      const saleSnap = await getDoc(
        doc(
          db,
          col("sales"),
          result.saleId
        )
      )

      const total = saleSnap.exists()
        ? firestoreNumber(
            saleSnap.data()?.total,
            0
          )
        : 0

      if (total > 0) {
        await applyGlobalDashboardStatsIncrement(
          sessionId,
          total
        )
      }
    } catch (aggregateErr) {
      console.error(
        "[DashboardAggregate] Bill saved but global stats increment failed — reconcile later:",
        aggregateErr
      )
    }
  }

  clearAdminScanSessionStorage()

  return result
}

/**
 * Cancel a live session without writing anything
 * to completed_bills.
 */
export async function cancelLiveBillingSession(
  sessionId: string
): Promise<void> {
  const liveSessionRef = doc(
    db,
    col("live_sessions"),
    sessionId
  )

  const liveSnap = await getDoc(
    liveSessionRef
  )

  if (!liveSnap.exists()) {
    throw new Error(
      `Live session not found: ${sessionId}`
    )
  }

  await updateDoc(liveSessionRef, {
    status: "cancelled",
  })

  clearAdminScanSessionStorage()
}

/**
 * Create a live billing session for admin barcode scanner checkout.
 */
export async function createScannerBillingSession(
  cashierLabel?: string
): Promise<string> {
  const ref = await addDoc(
    collection(db, col("live_sessions")),
    {
      status: "active",
      createdAt: Timestamp.now(),
      source: "admin_scanner",
      ...(cashierLabel
        ? {
            cashierId: cashierLabel,
          }
        : {}),
    }
  )

  await setDoc(
    ref,
    {
      sessionId: ref.id,
    },
    {
      merge: true,
    }
  )

  return ref.id
}

function toBillingProduct(
  docId: string,
  data: Record<string, unknown>,
  scanned: string
): BillingProductCandidate {
  const storedBarcode =
    normalizeScannedBarcode(
      String(data.barcode ?? "")
    )

  const billed =
    billingLineFromCatalog({
      price: firestoreNumber(
        data.price,
        0
      ),
      mrp: firestoreNumber(
        data.mrp,
        0
      ),
      discountPercent:
        clampDiscountPercent(
          firestoreNumber(
            data.discountPercent,
            0
          )
        ),
    })

  return {
    productId: docId,
    barcode:
      storedBarcode ||
      docId ||
      scanned,
    name:
      String(data.name ?? "").trim() ||
      storedBarcode ||
      scanned ||
      docId,
    price: billed.price,
    discountPercent:
      billed.discountPercent,
    ...(billed.mrp &&
    billed.mrp > 0
      ? {
          mrp: billed.mrp,
        }
      : {}),
    stock: firestoreNumber(data.stock, 0),
    unit: String(data.unit ?? data.units ?? "pcs"),
  }
}

export async function lookupProductsForBilling(
  barcode: string,
  cachedProducts?: BarcodeProductRef[]
): Promise<BillingProductCandidate[]> {
  const scanned =
    normalizeScannedBarcode(barcode)

  if (!scanned) return []

  /*
   * Fastest path when the billing page already
   * has cached product data.
   */
  if (cachedProducts && cachedProducts.length > 0) {
    const matchedRefs = cachedProducts.filter((p) =>
      barcodesLooseMatch(p.barcode ?? "", scanned) ||
      barcodesLooseMatch(p.id, scanned) ||
      (p.barcodeKeys ?? []).some((k) => barcodesLooseMatch(k, scanned))
    )
    if (matchedRefs.length > 0) {
      let fullRows: any[] = []
      try {
        fullRows = await loadProductCache()
      } catch {}
      const fullMap = new Map(fullRows.map((r) => [r.id, r]))

      return matchedRefs.map((cached) => {
        const full = fullMap.get(cached.id)
        const storedBarcode = normalizeScannedBarcode(cached.barcode ?? "")
        const billed = billingLineFromCatalog({
          price: cached.price,
          mrp: cached.mrp,
          discountPercent: cached.discountPercent,
        })
        return {
          productId: cached.id,
          barcode: storedBarcode || cached.id,
          name: cached.name,
          price: billed.price,
          discountPercent: billed.discountPercent,
          ...(billed.mrp && billed.mrp > 0 ? { mrp: billed.mrp } : {}),
          stock: full?.stock ?? 0,
          unit: full?.unit || "pcs",
        }
      })
    }
  }

  /*
   * Query Firestore products collection
   */
  const candidateDocs = new Map<string, { id: string; data: Record<string, unknown> }>()

  // 1. Direct doc lookup by ID
  try {
    const byId = await getDoc(
      doc(
        db,
        col("products"),
        scanned
      )
    )
    if (byId.exists()) {
      candidateDocs.set(byId.id, { id: byId.id, data: byId.data() as Record<string, unknown> })
    }
  } catch (err) {
    console.warn("lookupProductsForBilling: direct lookup failed", err)
  }

  // 2. Barcode query
  for (const value of barcodeQueryValues(scanned)) {
    try {
      const byBarcode = await getDocs(
        query(
          collection(db, col("products")),
          where("barcode", "==", value)
        )
      )
      for (const d of byBarcode.docs) {
        candidateDocs.set(d.id, { id: d.id, data: d.data() as Record<string, unknown> })
      }
    } catch (err) {
      console.warn("lookupProductsForBilling: query failed for value", value, err)
    }
  }

  if (candidateDocs.size > 0) {
    const results: BillingProductCandidate[] = []
    for (const item of candidateDocs.values()) {
      results.push(toBillingProduct(item.id, item.data, scanned))
    }
    return results
  }

  // 3. Draft products check
  try {
    const draftHit = await findDraftProductSnap(db, scanned)
    if (draftHit) {
      const data = draftHit.data() as Record<string, unknown>
      if (!isDraftBillableStatus(data.status)) {
        throw new Error(DRAFT_BILLING_BLOCKED_MESSAGE)
      }
      return [toBillingProduct(draftHit.id, data, scanned)]
    }
  } catch (draftErr) {
    if (draftErr instanceof Error && draftErr.message === DRAFT_BILLING_BLOCKED_MESSAGE) {
      throw draftErr
    }
  }

  // 4. Offline IDB cache
  try {
    const cachedRef = await lookupProductFromIdb(scanned)
    if (cachedRef?.id) {
      const rows = await loadProductCache()
      const matches = rows.filter((r) =>
        barcodesLooseMatch(r.barcode ?? "", scanned) ||
        barcodesLooseMatch(r.id, scanned) ||
        (r.barcodeKeys ?? []).some((k) => barcodesLooseMatch(k, scanned))
      )
      if (matches.length > 0) {
        return matches.map((m) => {
          const storedBarcode = normalizeScannedBarcode(m.barcode ?? "")
          const billed = billingLineFromCatalog({
            price: m.price,
            mrp: m.mrp,
            discountPercent: m.discountPercent,
          })
          return {
            productId: m.id,
            barcode: storedBarcode || m.id,
            name: m.name,
            price: billed.price,
            discountPercent: billed.discountPercent,
            ...(billed.mrp && billed.mrp > 0 ? { mrp: billed.mrp } : {}),
            stock: m.stock ?? 0,
            unit: m.unit || "pcs",
          }
        })
      }
    }
  } catch (idbErr) {
    console.warn("lookupProductsForBilling: IDB lookup failed", idbErr)
  }

  return []
}

export async function lookupProductForBilling(
  barcode: string,
  cachedProducts?: BarcodeProductRef[]
): Promise<{
  barcode: string
  name: string
  price: number
  mrp?: number
  discountPercent?: number
  productId?: string
} | null> {
  const products = await lookupProductsForBilling(barcode, cachedProducts)
  if (products.length === 0) return null
  const p = products[0]
  return {
    productId: p.productId,
    barcode: p.barcode,
    name: p.name,
    price: p.price,
    discountPercent: p.discountPercent,
    ...(p.mrp && p.mrp > 0 ? { mrp: p.mrp } : {}),
  }
}

/**
 * Find existing session line item doc for a barcode.
 *
 * Fast path:
 *   Direct document lookup using barcode-derived ID.
 *
 * Slow path:
 *   Full session item scan only for legacy/mobile
 *   sessions with non-standard document IDs.
 */
async function findSessionItemRef(
  sessionId: string,
  barcode: string,
  mrp?: number,
  productId?: string
): Promise<DocumentReference | null> {
  const targetDocId = toSessionItemDocId(barcode, mrp, productId)
  const directRef = doc(
    db,
    col("live_sessions"),
    sessionId,
    "items",
    targetDocId
  )

  const directSnap = await getDoc(directRef)
  if (directSnap.exists()) {
    return directRef
  }

  const candidates = new Set<string>()
  for (const c of getBarcodeLookupCandidates(barcode)) {
    candidates.add(toSessionItemDocId(c, mrp, productId))
    candidates.add(c)
  }

  for (const candidate of candidates) {
    const candidateRef = doc(
      db,
      col("live_sessions"),
      sessionId,
      "items",
      candidate
    )
    const candidateSnap = await getDoc(candidateRef)
    if (candidateSnap.exists()) {
      return candidateRef
    }
  }

  const itemsSnap = await getDocs(
    collection(
      db,
      col("live_sessions"),
      sessionId,
      "items"
    )
  )

  for (const itemDoc of itemsSnap.docs) {
    const data =
      itemDoc.data() as Record<string, unknown>

    const itemBarcode = String(data.barcode ?? "")
    const itemMrp = firestoreNumber(data.mrp, 0)
    const itemProductId = String(data.productId ?? "")

    const barcodesToCheck = [
      itemBarcode,
      itemDoc.id,
    ]

    const matchesBarcode = barcodesToCheck.some((raw) =>
      Boolean(raw) && (getBarcodeLookupCandidates(raw).some((c) => candidates.has(c)) || barcodesLooseMatch(raw, barcode))
    )

    if (!matchesBarcode) continue

    if (mrp != null && mrp > 0) {
      if (itemMrp === mrp) return itemDoc.ref
    } else if (productId && itemProductId === productId) {
      return itemDoc.ref
    } else if (!mrp && itemMrp === 0) {
      return itemDoc.ref
    }
  }

  return null
}

/**
 * Add or increment a scanned product in a live session.
 */
export async function scanItemIntoSession(
  sessionId: string,
  barcode: string,
  cachedProducts?: BarcodeProductRef[]
): Promise<LiveBillingLineItem> {
  const cleaned =
    normalizeScannedBarcode(barcode)

  const product =
    await lookupProductForBilling(
      cleaned,
      cachedProducts
    )

  if (!product) {
    throw new Error(
      `Product not found for barcode: ${
        cleaned || barcode.trim()
      }`
    )
  }

  const existingRef =
    await findSessionItemRef(
      sessionId,
      product.barcode,
      product.mrp,
      product.productId
    )

  const billedDiscount =
    clampDiscountPercent(
      product.discountPercent ?? 0
    )

  if (existingRef) {
    await setDoc(
      existingRef,
      {
        quantity: increment(1),
        qty: increment(1),
        updatedAt: serverTimestamp(),
      },
      {
        merge: true,
      }
    )

    let updatedSnap

    try {
      updatedSnap =
        await getDocFromServer(
          existingRef
        )
    } catch {
      updatedSnap =
        await getDoc(existingRef)
    }

    const data =
      (updatedSnap.data() ?? {}) as Record<
        string,
        unknown
      >

    const qty =
      liveSessionItemQuantity(data)

    return {
      barcode: product.barcode,
      name: product.name,

      price: firestoreNumber(
        data.price,
        product.price
      ),

      quantity: qty > 0 ? qty : 1,

      discountPercent:
        clampDiscountPercent(
          firestoreNumber(
            data.discountPercent,
            billedDiscount
          )
        ),

      ...(product.mrp &&
      product.mrp > 0
        ? {
            mrp: product.mrp,
          }
        : {}),
    }
  }

  const itemRef = doc(
    db,
    col("live_sessions"),
    sessionId,
    "items",
    toSessionItemDocId(
      product.barcode,
      product.mrp,
      product.productId
    )
  )

  await setDoc(itemRef, {
    barcode: product.barcode,
    name: product.name,
    price: product.price,

    ...(product.mrp &&
    product.mrp > 0
      ? {
          mrp: product.mrp,
        }
      : {}),

    ...(billedDiscount > 0
      ? {
          discountPercent:
            billedDiscount,
        }
      : {}),

    ...(product.productId
      ? {
          productId: product.productId,
        }
      : {}),

    quantity: 1,
    qty: 1,
    updatedAt: serverTimestamp(),
  })

  return {
    barcode: product.barcode,
    name: product.name,
    price: product.price,
    quantity: 1,
    discountPercent:
      billedDiscount,

    ...(product.mrp &&
    product.mrp > 0
      ? {
          mrp: product.mrp,
        }
      : {}),
  }
}

export type PendingScanLine = {
  barcode: string
  name: string
  price: number
  quantity: number
  discountPercent?: number
  mrp?: number
  productId?: string
}

/** Add a previewed scan to the bill. Edits apply to this bill line only, not inventory. */
export async function commitScannedItemToSession(
  sessionId: string,
  input: PendingScanLine
): Promise<LiveBillingLineItem> {
  const barcode = normalizeScannedBarcode(input.barcode) || input.barcode.trim()
  const name = input.name.trim()
  if (!barcode) throw new Error("Barcode is required")
  if (!name) throw new Error("Product name is required")

  const addQty = Math.max(1, Math.floor(Number(input.quantity) || 1))
  const price = Math.max(0, Number(input.price))
  if (!Number.isFinite(price)) throw new Error("Enter a valid price")
  const discountPercent = clampDiscountPercent(input.discountPercent ?? 0)
  const mrp = input.mrp && input.mrp > 0 ? input.mrp : undefined
  const productId = input.productId?.trim() || undefined

  const existingRef = await findSessionItemRef(sessionId, barcode, mrp, productId)
  const payload = {
    barcode,
    name,
    price,
    discountPercent,
    updatedAt: serverTimestamp(),
    ...(mrp ? { mrp } : {}),
    ...(productId ? { productId } : {}),
  }

  if (existingRef) {
    await setDoc(
      existingRef,
      {
        ...payload,
        quantity: increment(addQty),
        qty: increment(addQty),
      },
      { merge: true }
    )
    let updatedSnap
    try {
      updatedSnap = await getDocFromServer(existingRef)
    } catch {
      updatedSnap = await getDoc(existingRef)
    }
    const data = (updatedSnap.data() ?? {}) as Record<string, unknown>
    const qty = liveSessionItemQuantity(data)
    return {
      barcode,
      name,
      price,
      quantity: qty > 0 ? qty : addQty,
      discountPercent,
      ...(mrp ? { mrp } : {}),
      ...(productId ? { productId } : {}),
    }
  }

  const targetDocId = toSessionItemDocId(barcode, mrp, productId)
  const itemRef = doc(db, col("live_sessions"), sessionId, "items", targetDocId)
  await setDoc(itemRef, {
    ...payload,
    quantity: addQty,
    qty: addQty,
  })

  return {
    barcode,
    name,
    price,
    quantity: addQty,
    discountPercent,
    ...(mrp ? { mrp } : {}),
    ...(productId ? { productId } : {}),
  }
}

/** Add a weighed loose item to the active live billing session. */
export async function commitLooseItemToSession(
  sessionId: string,
  line: LooseBillingLine
): Promise<LiveBillingLineItem> {
  const docId = `loose_${line.lineKey}`.replace(/[/\\\s]/g, "_")
  const itemRef = doc(db, col("live_sessions"), sessionId, "items", docId)
  await setDoc(itemRef, {
    barcode: line.barcode,
    name: line.productName,
    price: line.ratePerKg,
    quantity: line.weightKg,
    qty: line.weightKg,
    discountPercent: 0,
    isLoose: true,
    looseProductId: line.productId,
    looseLineKey: line.lineKey,
    weightGrams: line.weightGrams,
    weightKg: line.weightKg,
    unit: line.unit,
    ratePerKg: line.ratePerKg,
    gstPercent: line.gstPercent,
    amount: line.amount,
    updatedAt: serverTimestamp(),
  })

  return {
    barcode: line.barcode,
    name: line.productName,
    price: line.ratePerKg,
    quantity: line.weightKg,
    discountPercent: 0,
    isLoose: true,
    looseProductId: line.productId,
    looseLineKey: line.lineKey,
    weightGrams: line.weightGrams,
    weightKg: line.weightKg,
    unit: line.unit,
    ratePerKg: line.ratePerKg,
    gstPercent: line.gstPercent,
    amount: line.amount,
  }
}

export function toSessionItemDocId(
  barcode: string,
  mrp?: number,
  productId?: string
): string {
  const cleanBarcode = barcode.replace(
    /[/\\]/g,
    "_"
  )
  if (mrp != null && Number.isFinite(mrp) && mrp > 0) {
    return `${cleanBarcode}_mrp_${String(mrp).replace(/[.\s]/g, "_")}`
  }
  if (productId && productId.trim() && productId !== barcode) {
    return `${cleanBarcode}_${productId.replace(/[/\\]/g, "_")}`
  }
  return cleanBarcode
}

function newManualItemDocId(): string {
  return `manual_${Date.now().toString(
    36
  )}_${Math.random()
    .toString(36)
    .slice(2, 8)}`.replace(
    /[/\\]/g,
    "_"
  )
}

/**
 * Add a custom line item (not from inventory scan).
 */
export async function addManualItemToSession(
  sessionId: string,
  input: {
    name: string
    quantity: number
    price: number
    discountPercent?: number
  }
): Promise<LiveBillingLineItem> {
  const name = input.name.trim()

  if (!name) {
    throw new Error(
      "Product name is required"
    )
  }

  const quantity = Math.max(
    1,
    Math.floor(
      Number(input.quantity) || 0
    )
  )

  const price = Math.max(
    0,
    Number(input.price)
  )

  if (!Number.isFinite(price)) {
    throw new Error(
      "Enter a valid price"
    )
  }

  const discountPercent =
    clampDiscountPercent(
      input.discountPercent ?? 0
    )

  const barcode = `OTHER-${Date.now()
    .toString(36)
    .toUpperCase()}`

  const itemRef = doc(
    db,
    col("live_sessions"),
    sessionId,
    "items",
    newManualItemDocId()
  )

  await setDoc(itemRef, {
    barcode,
    name,
    price,
    quantity,
    qty: quantity,
    discountPercent,
    source: "manual",
  })

  return {
    barcode,
    name,
    price,
    quantity,
    discountPercent,
  }
}

/**
 * Remove a product line entirely from an active live session.
 */
export async function removeItemFromSession(
  sessionId: string,
  itemDocId: string
): Promise<void> {
  await deleteDoc(
    doc(
      db,
      col("live_sessions"),
      sessionId,
      "items",
      itemDocId
    )
  )
}

/**
 * Set line quantity manually.
 * Removes line if qty <= 0.
 */
export async function updateSessionItemQuantity(
  sessionId: string,
  itemDocId: string,
  quantity: number
): Promise<void> {
  const nextQty = itemDocId.startsWith("loose_")
    ? Math.round(quantity * 1000) / 1000
    : Math.floor(quantity)

  if (nextQty <= 0) {
    await removeItemFromSession(
      sessionId,
      itemDocId
    )

    return
  }

  await updateDoc(
    doc(
      db,
      col("live_sessions"),
      sessionId,
      "items",
      itemDocId
    ),
    {
      quantity: nextQty,
      qty: nextQty,
    }
  )
}

/**
 * Override selling rate for a line item.
 */
export async function updateSessionItemPrice(
  sessionId: string,
  itemDocId: string,
  price: number
): Promise<void> {
  const nextPrice = Math.max(
    0,
    Number(price)
  )

  if (!Number.isFinite(nextPrice)) {
    throw new Error(
      "Invalid price"
    )
  }

  await updateDoc(
    doc(
      db,
      col("live_sessions"),
      sessionId,
      "items",
      itemDocId
    ),
    {
      price: nextPrice,
    }
  )
}

/**
 * Apply per-line discount % (0–100).
 */
export async function updateSessionItemDiscount(
  sessionId: string,
  itemDocId: string,
  discountPercent: number
): Promise<void> {
  const next =
    clampDiscountPercent(
      discountPercent
    )

  await updateDoc(
    doc(
      db,
      col("live_sessions"),
      sessionId,
      "items",
      itemDocId
    ),
    {
      discountPercent: next,
    }
  )
}