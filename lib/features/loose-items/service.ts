import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  where,
  type Unsubscribe,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { omitUndefinedFields } from "@/lib/utils"
import { barcodeQueryValues } from "@/lib/stock"
import { hasLiveProductWithBarcode } from "@/lib/features/inventory/services/product_lookup_service"
import { getDraftProductByBarcode } from "@/lib/features/inventory/services/draft_product_service"
import { generateLooseBarcode, looseBarcodeError, normalizeLooseBarcode } from "@/lib/features/loose-items/barcode"
import { roundKg, roundMoney } from "@/lib/features/loose-items/calculations"
import {
  LOOSE_PRODUCTS_COLLECTION,
  LOOSE_RATE_HISTORY_COLLECTION,
  LOOSE_SALE_LINES_COLLECTION,
  LOOSE_STOCK_LEDGER_COLLECTION,
  type LooseBillingLine,
  type LooseItemStatus,
  type LooseProduct,
  type LooseProductInput,
  type LooseRateHistoryEntry,
} from "@/lib/features/loose-items/models"

function productsCol() {
  return collection(db, col(LOOSE_PRODUCTS_COLLECTION))
}

function historyCol() {
  return collection(db, col(LOOSE_RATE_HISTORY_COLLECTION))
}

function requireClientDb(): void {
  if (typeof window === "undefined") throw new Error("Loose items can only be saved in the browser")
}

function asStatus(value: unknown): LooseItemStatus {
  return value === "inactive" ? "inactive" : "active"
}

function asIso(value: unknown): string {
  if (value instanceof Timestamp) return value.toDate().toISOString()
  if (typeof value === "string" && value) return value
  return new Date().toISOString()
}

function mapProduct(id: string, data: Record<string, unknown>): LooseProduct {
  const minRaw = data.minStockKg
  const minStockKg =
    minRaw == null || minRaw === "" || !Number.isFinite(Number(minRaw)) ? null : roundKg(Number(minRaw))
  return {
    id,
    name: String(data.name ?? "").trim(),
    category: String(data.category ?? "").trim() || "Other",
    barcode: normalizeLooseBarcode(String(data.barcode ?? "")),
    ratePerKg: roundMoney(Number(data.ratePerKg ?? 0)),
    gstPercent: roundMoney(Number(data.gstPercent ?? 0)),
    stockKg: roundKg(Number(data.stockKg ?? 0)),
    minStockKg,
    status: asStatus(data.status),
    createdAt: asIso(data.createdAt),
    updatedAt: asIso(data.updatedAt),
  }
}

function mapHistory(id: string, data: Record<string, unknown>): LooseRateHistoryEntry {
  const previous = data.previousRatePerKg
  return {
    id,
    productId: String(data.productId ?? ""),
    productName: String(data.productName ?? ""),
    previousRatePerKg:
      previous == null || previous === "" || !Number.isFinite(Number(previous))
        ? null
        : roundMoney(Number(previous)),
    ratePerKg: roundMoney(Number(data.ratePerKg ?? 0)),
    changedAt: asIso(data.changedAt),
  }
}

export function subscribeLooseProducts(onData: (rows: LooseProduct[]) => void, onError: (error: Error) => void): Unsubscribe {
  requireClientDb()
  return onSnapshot(
    productsCol(),
    (snap) => {
      const rows = snap.docs
        .map((item) => mapProduct(item.id, item.data() as Record<string, unknown>))
        .sort((a, b) => a.name.localeCompare(b.name, "en", { sensitivity: "base" }))
      onData(rows)
    },
    (error) => onError(error instanceof Error ? error : new Error("Could not load loose items"))
  )
}

export async function findLooseProductByBarcode(code: string): Promise<LooseProduct | null> {
  requireClientDb()
  const values = barcodeQueryValues(code).filter((value): value is string => typeof value === "string")
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) continue
    seen.add(value)
    const snap = await getDocs(query(productsCol(), where("barcode", "==", value), limit(1)))
    if (!snap.empty) {
      const item = snap.docs[0]
      return mapProduct(item.id, item.data() as Record<string, unknown>)
    }
  }
  return null
}

async function assertBarcodeFree(barcode: string, exceptProductId?: string): Promise<void> {
  const formatError = looseBarcodeError(barcode)
  if (formatError) throw new Error(formatError)

  const existingLoose = await findLooseProductByBarcode(barcode)
  if (existingLoose && existingLoose.id !== exceptProductId) {
    throw new Error(`Barcode ${barcode} is already used by loose item "${existingLoose.name}"`)
  }

  if (await hasLiveProductWithBarcode(barcode)) {
    throw new Error(`Barcode ${barcode} is already used by a packaged product`)
  }

  const draft = await getDraftProductByBarcode(db, barcode)
  if (draft) {
    throw new Error(`Barcode ${barcode} is already used by a draft product`)
  }
}

export async function generateUniqueLooseBarcode(): Promise<string> {
  requireClientDb()
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const barcode = generateLooseBarcode(Date.now() + attempt, Math.floor(Math.random() * 1000))
    try {
      await assertBarcodeFree(barcode)
      return barcode
    } catch {
      // try another code
    }
  }
  throw new Error("Could not generate a unique barcode. Enter one manually.")
}

function validateProductInput(input: LooseProductInput): {
  name: string
  category: string
  barcode: string
  ratePerKg: number
  gstPercent: number
  stockKg: number
  minStockKg: number | null
  status: LooseItemStatus
} {
  const name = input.name.trim()
  if (!name) throw new Error("Product name is required")
  const category = input.category.trim()
  if (!category) throw new Error("Category is required")
  const barcode = normalizeLooseBarcode(input.barcode)
  const barcodeError = looseBarcodeError(barcode)
  if (barcodeError) throw new Error(barcodeError)
  const ratePerKg = roundMoney(input.ratePerKg)
  if (!(ratePerKg > 0)) throw new Error("Rate per kg must be greater than zero")
  const gstPercent = roundMoney(input.gstPercent)
  if (!Number.isFinite(gstPercent) || gstPercent < 0 || gstPercent > 100) {
    throw new Error("GST rate must be between 0 and 100")
  }
  const stockKg = roundKg(input.stockKg ?? 0)
  if (!Number.isFinite(stockKg) || stockKg < 0) throw new Error("Stock must be zero or greater")
  const minRaw = input.minStockKg
  if (minRaw != null && !Number.isFinite(minRaw)) throw new Error("Minimum stock must be a number")
  const minStockKg = minRaw == null ? null : roundKg(minRaw)
  if (minStockKg != null && minStockKg < 0) throw new Error("Minimum stock cannot be negative")
  return {
    name,
    category,
    barcode,
    ratePerKg,
    gstPercent,
    stockKg,
    minStockKg,
    status: input.status === "inactive" ? "inactive" : "active",
  }
}

export async function addLooseProduct(input: LooseProductInput): Promise<string> {
  requireClientDb()
  const clean = validateProductInput(input)
  await assertBarcodeFree(clean.barcode)
  const now = Timestamp.now()
  const ref = doc(productsCol())
  const historyRef = doc(historyCol())
  await runTransaction(db, async (tx) => {
    tx.set(ref, omitUndefinedFields({
      name: clean.name,
      category: clean.category,
      barcode: clean.barcode,
      ratePerKg: clean.ratePerKg,
      gstPercent: clean.gstPercent,
      stockKg: clean.stockKg,
      minStockKg: clean.minStockKg,
      status: clean.status,
      createdAt: now,
      updatedAt: now,
    }))
    tx.set(historyRef, {
      productId: ref.id,
      productName: clean.name,
      previousRatePerKg: null,
      ratePerKg: clean.ratePerKg,
      changedAt: now,
    })
  })
  return ref.id
}

export async function updateLooseProduct(
  productId: string,
  input: LooseProductInput,
  current: LooseProduct
): Promise<void> {
  requireClientDb()
  const clean = validateProductInput({ ...input, stockKg: current.stockKg })
  if (clean.barcode !== current.barcode) await assertBarcodeFree(clean.barcode, productId)
  const now = Timestamp.now()
  const ref = doc(db, col(LOOSE_PRODUCTS_COLLECTION), productId)
  const rateChanged = clean.ratePerKg !== current.ratePerKg
  const historyRef = rateChanged ? doc(historyCol()) : null
  await runTransaction(db, async (tx) => {
    tx.update(ref, omitUndefinedFields({
      name: clean.name,
      category: clean.category,
      barcode: clean.barcode,
      ratePerKg: clean.ratePerKg,
      gstPercent: clean.gstPercent,
      minStockKg: clean.minStockKg,
      status: clean.status,
      updatedAt: now,
    }))
    if (historyRef) {
      tx.set(historyRef, {
        productId,
        productName: clean.name,
        previousRatePerKg: current.ratePerKg,
        ratePerKg: clean.ratePerKg,
        changedAt: now,
      })
    }
  })
}

export async function changeLooseRate(product: LooseProduct, nextRatePerKg: number): Promise<void> {
  requireClientDb()
  const ratePerKg = roundMoney(nextRatePerKg)
  if (!(ratePerKg > 0)) throw new Error("Rate per kg must be greater than zero")
  if (ratePerKg === product.ratePerKg) return
  const now = Timestamp.now()
  await runTransaction(db, async (tx) => {
    tx.update(doc(db, col(LOOSE_PRODUCTS_COLLECTION), product.id), {
      ratePerKg,
      updatedAt: now,
    })
    tx.set(doc(historyCol()), {
      productId: product.id,
      productName: product.name,
      previousRatePerKg: product.ratePerKg,
      ratePerKg,
      changedAt: now,
    })
  })
}

export async function deleteLooseProduct(productId: string): Promise<void> {
  requireClientDb()
  const id = productId.trim()
  if (!id) throw new Error("Loose item is missing")
  await deleteDoc(doc(db, col(LOOSE_PRODUCTS_COLLECTION), id))
}

export async function setLooseStatus(product: LooseProduct, status: LooseItemStatus): Promise<void> {
  requireClientDb()
  if (product.status === status) return
  await runTransaction(db, async (tx) => {
    tx.update(doc(db, col(LOOSE_PRODUCTS_COLLECTION), product.id), {
      status,
      updatedAt: Timestamp.now(),
    })
  })
}

export async function listLooseRateHistory(productId: string): Promise<LooseRateHistoryEntry[]> {
  requireClientDb()
  const snap = await getDocs(query(historyCol(), where("productId", "==", productId)))
  return snap.docs
    .map((item) => mapHistory(item.id, item.data() as Record<string, unknown>))
    .sort((a, b) => b.changedAt.localeCompare(a.changedAt))
}

function ledgerId(saleId: string, lineKey: string): string {
  return `${saleId}__${lineKey}`.replace(/[/\s]/g, "_")
}

/**
 * Deduct loose stock and store the rate snapshot for a completed sale.
 * Safe to call again with the same sale id and line keys: already applied lines are skipped.
 * Do not call this for a cancelled weight popup.
 */
export async function commitLooseLinesAfterSale(input: {
  saleId: string
  lines: LooseBillingLine[]
}): Promise<{ deducted: number; skipped: number }> {
  requireClientDb()
  const saleId = input.saleId.trim()
  if (!saleId) throw new Error("Sale id is required before stock can be deducted")
  if (input.lines.length === 0) return { deducted: 0, skipped: 0 }

  const result = await runTransaction(db, async (tx) => {
    let deducted = 0
    let skipped = 0
    const reads = []
    for (const line of input.lines) {
      const ledgerRef = doc(db, col(LOOSE_STOCK_LEDGER_COLLECTION), ledgerId(saleId, line.lineKey))
      const productRef = doc(db, col(LOOSE_PRODUCTS_COLLECTION), line.productId)
      const saleRef = doc(db, col(LOOSE_SALE_LINES_COLLECTION), ledgerId(saleId, line.lineKey))
      reads.push({
        line,
        ledgerRef,
        productRef,
        saleRef,
        ledgerSnap: await tx.get(ledgerRef),
        productSnap: await tx.get(productRef),
      })
    }
    const now = Timestamp.now()
    for (const row of reads) {
      if (row.ledgerSnap.exists()) {
        skipped += 1
        continue
      }
      if (!row.productSnap.exists()) {
        throw new Error(`Loose item not found for ${row.line.productName}`)
      }
      const weightKg = roundKg(row.line.weightKg)
      if (!(weightKg > 0)) throw new Error("Weight must be greater than zero")
      const current = roundKg(Number(row.productSnap.data()?.stockKg ?? 0))
      tx.update(row.productRef, {
        stockKg: roundKg(current - weightKg),
        updatedAt: now,
      })
      tx.set(row.ledgerRef, {
        productId: row.line.productId,
        saleId,
        lineKey: row.line.lineKey,
        weightKg,
        direction: "sale",
        createdAt: now,
      })
      tx.set(row.saleRef, {
        saleId,
        productId: row.line.productId,
        productName: row.line.productName,
        barcode: row.line.barcode,
        weightGrams: row.line.weightGrams,
        weightKg,
        unit: "kg",
        ratePerKg: row.line.ratePerKg,
        amount: row.line.amount,
        gstPercent: row.line.gstPercent,
        lineKey: row.line.lineKey,
        createdAt: now,
      })
      deducted += 1
    }
    return { deducted, skipped }
  })
  return result
}
