import {
  collection,
  doc,
  getDoc,
  getDocs,
  query,
  runTransaction,
  Timestamp,
  where,
  type DocumentData,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { NO_EXPIRY_BATCH_DATE, isNoExpiryBatch } from "@/lib/inventory/no-expiry-batch"
import { convertTimestamp } from "@/lib/inventory/product-from-doc"
import {
  barcodeQueryValues,
  barcodesLooseMatch,
  coerceProductStockFromFirestore,
  firestoreNumber,
  normalizeProductUnit,
  normalizeScannedBarcode,
} from "@/lib/stock"

/** Product fields this screen is allowed to read. Writes never change these. */
export type StockInwardProduct = {
  id: string
  name: string
  barcode: string
  stock: number
  unit: string
  price: number
  mrp?: number
  category: string
}

/** One lot under `products/{id}/batches`. Sales already deduct `quantity` by earliest expiry. */
export type StockInwardBatch = {
  id: string
  quantity: number
  /** Original quantity of a stock-inward entry. Absent on older batches. */
  receivedQuantity: number | null
  purchasePrice: number | null
  expiryDate: Date
  createdAt: Date
  noExpiry: boolean
  source: string | null
}

export type StockInwardResult = {
  productId: string
  batchId: string
  stock: number
}

function roundQty(value: number): number {
  return Math.round(value * 1000) / 1000
}

/** Positive quantity stored on the new batch. */
export function parseInwardQuantity(raw: string): number {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("Enter the new stock quantity")
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n <= 0) throw new Error("Quantity must be greater than 0")
  const rounded = roundQty(n)
  if (rounded <= 0) throw new Error("Quantity must be greater than 0")
  return rounded
}

/** Purchase price stored on the new batch only. */
export function parsePurchasePrice(raw: string): number {
  const trimmed = raw.trim()
  if (!trimmed) throw new Error("Enter the purchase price")
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0) throw new Error("Purchase price cannot be negative")
  return Math.round(n * 100) / 100
}

/** Calendar date from `<input type="date">`, same ISO form used by Add product. */
export function parseExpiryInput(raw: string): Date {
  const trimmed = raw.trim()
  if (!/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) throw new Error("Enter a valid expiry date")
  const date = new Date(trimmed)
  if (Number.isNaN(date.getTime())) throw new Error("Enter a valid expiry date")
  return date
}

/** Available quantity across batches. Zero and missing rows do not add stock. */
export function availableBatchQuantity(batches: { quantity: number }[]): number {
  return roundQty(
    batches.reduce((sum, batch) => {
      const quantity = Number(batch.quantity)
      return sum + (Number.isFinite(quantity) && quantity > 0 ? quantity : 0)
    }, 0)
  )
}

/**
 * Stock after a new inward.
 * Uses whichever is larger of the product stock field and the batch sum, then adds the new quantity.
 * When those two already match, the result is the sum of every batch including the new one.
 * A higher product stock field is kept, so unbatched stock is not wiped.
 */
export function stockTotalAfterInward(
  currentStock: number,
  existingBatchQuantity: number,
  inwardQuantity: number
): number {
  const current = Number.isFinite(currentStock) && currentStock > 0 ? currentStock : 0
  const batched = Number.isFinite(existingBatchQuantity) && existingBatchQuantity > 0 ? existingBatchQuantity : 0
  const add = Number.isFinite(inwardQuantity) && inwardQuantity > 0 ? inwardQuantity : 0
  return roundQty(Math.max(current, batched) + add)
}

function mapInwardProduct(id: string, data: Record<string, unknown>): StockInwardProduct {
  const mrp = firestoreNumber(data.mrp, NaN)
  return {
    id,
    name: String(data.name ?? "").trim() || "Unnamed product",
    barcode: String(data.barcode ?? "").trim(),
    stock: coerceProductStockFromFirestore(data),
    unit: normalizeProductUnit(data.unit ?? data.units),
    price: firestoreNumber(data.price, 0),
    ...(Number.isFinite(mrp) && mrp > 0 ? { mrp } : {}),
    category: String(data.category ?? "").trim(),
  }
}

function mapInwardBatch(id: string, data: Record<string, unknown>): StockInwardBatch {
  const received = firestoreNumber(data.receivedQuantity, NaN)
  const cost = firestoreNumber(data.costPrice, NaN)
  const purchase = firestoreNumber(data.purchasePrice, NaN)
  return {
    id,
    quantity: firestoreNumber(data.quantity, 0),
    receivedQuantity: Number.isFinite(received) ? received : null,
    purchasePrice: Number.isFinite(cost) ? cost : Number.isFinite(purchase) ? purchase : null,
    expiryDate: convertTimestamp(data.expiryDate),
    createdAt: convertTimestamp(data.createdAt),
    noExpiry: isNoExpiryBatch(data),
    source: typeof data.source === "string" && data.source.trim() ? data.source.trim() : null,
  }
}

export async function getProductForInward(productId: string): Promise<StockInwardProduct | null> {
  const id = productId.trim()
  if (!id) return null
  const snap = await getDoc(doc(db, col("products"), id))
  if (!snap.exists()) return null
  return mapInwardProduct(snap.id, snap.data() as Record<string, unknown>)
}

/** Existing products only. Does not create a product when the barcode is unknown. */
export async function findProductsByBarcode(code: string): Promise<StockInwardProduct[]> {
  const cleaned = normalizeScannedBarcode(code)
  if (!cleaned) return []

  const found = new Map<string, StockInwardProduct>()
  const remember = (id: string, data: Record<string, unknown>) => {
    if (found.has(id)) return
    const barcode = String(data.barcode ?? "")
    if (!barcodesLooseMatch(barcode, cleaned) && !barcodesLooseMatch(id, cleaned)) return
    found.set(id, mapInwardProduct(id, data))
  }

  for (const value of barcodeQueryValues(cleaned)) {
    const snap = await getDocs(
      query(collection(db, col("products")), where("barcode", "==", value))
    )
    for (const item of snap.docs) {
      remember(item.id, item.data() as Record<string, unknown>)
    }
  }

  if (/^[a-zA-Z0-9]{10,28}$/.test(cleaned)) {
    const byId = await getDoc(doc(db, col("products"), cleaned))
    if (byId.exists()) remember(byId.id, byId.data() as Record<string, unknown>)
  }

  return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

export async function listProductInwardBatches(productId: string): Promise<StockInwardBatch[]> {
  const id = productId.trim()
  if (!id) return []
  const snap = await getDocs(collection(db, col("products"), id, "batches"))
  return snap.docs
    .map((item) => mapInwardBatch(item.id, item.data() as Record<string, unknown>))
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id))
}

/**
 * Add one new batch and raise product stock.
 * Existing batch documents are not read for update and are not written.
 * Product name, barcode, price, and cost stay as they are.
 */
export async function addStockInward(input: {
  productId: string
  quantity: number
  purchasePrice: number
  expiryDate: Date | null
  noExpiry: boolean
}): Promise<StockInwardResult> {
  const productId = input.productId.trim()
  if (!productId) throw new Error("Select an existing product")

  const quantity = roundQty(Number(input.quantity))
  if (!Number.isFinite(quantity) || quantity <= 0) throw new Error("Quantity must be greater than 0")

  const purchasePrice = Math.round(Number(input.purchasePrice) * 100) / 100
  if (!Number.isFinite(purchasePrice) || purchasePrice < 0) {
    throw new Error("Purchase price cannot be negative")
  }

  if (input.noExpiry && input.expiryDate) {
    throw new Error("Clear the expiry date or uncheck No expiry")
  }

  let expiryDate: Date
  if (input.noExpiry) {
    expiryDate = NO_EXPIRY_BATCH_DATE
  } else if (input.expiryDate instanceof Date && !Number.isNaN(input.expiryDate.getTime())) {
    expiryDate = input.expiryDate
  } else {
    throw new Error("Enter an expiry date or choose No expiry")
  }

  const productRef = doc(db, col("products"), productId)
  const batchesRef = collection(db, col("products"), productId, "batches")
  const batchRef = doc(batchesRef)
  const openingRef = doc(batchesRef)
  const existingBatches = await getDocs(batchesRef)
  // A transaction can re-read a few hundred documents. Above that, add onto the stock field.
  const canReReadBatches = existingBatches.size <= 450

  const stock = await runTransaction(db, async (tx) => {
    const productSnap = await tx.get(productRef)
    if (!productSnap.exists()) {
      throw new Error("Product not found. Stock inward only updates an existing product.")
    }

    const productData = productSnap.data() as Record<string, unknown>
    const currentStock = coerceProductStockFromFirestore(productData)
    let nextStock: number
    let openingQty = 0
    if (canReReadBatches) {
      // Re-read known batches only. Their documents are never written here.
      let existingBatchQty = 0
      for (const batchDoc of existingBatches.docs) {
        const fresh = await tx.get(batchDoc.ref)
        if (!fresh.exists()) continue
        const quantityOnBatch = firestoreNumber((fresh.data() as DocumentData).quantity, 0)
        if (quantityOnBatch > 0) existingBatchQty += quantityOnBatch
      }
      const alreadyCaptured = productData.stockOpeningCaptured === true
      const gap = roundQty(Math.max(0, currentStock) - existingBatchQty)
      if (!alreadyCaptured && gap > 0) openingQty = gap
      nextStock = stockTotalAfterInward(currentStock, existingBatchQty, quantity)
    } else {
      const current = currentStock > 0 ? currentStock : 0
      nextStock = roundQty(current + quantity)
    }

    if (openingQty > 0) {
      tx.set(openingRef, {
        expiryDate: Timestamp.fromDate(NO_EXPIRY_BATCH_DATE),
        quantity: openingQty,
        receivedQuantity: openingQty,
        createdAt: Timestamp.fromDate(convertTimestamp(productData.createdAt)),
        source: "opening-stock",
        noExpiry: true,
      })
    }

    tx.set(batchRef, {
      expiryDate: Timestamp.fromDate(expiryDate),
      quantity,
      receivedQuantity: quantity,
      costPrice: purchasePrice,
      createdAt: Timestamp.now(),
      source: "stock-inward",
      ...(input.noExpiry ? { noExpiry: true } : {}),
    })
    tx.update(productRef, {
      stock: nextStock,
      updatedAt: Timestamp.now(),
      ...(openingQty > 0 ? { stockOpeningCaptured: true } : {}),
    })
    return nextStock
  })

  return { productId, batchId: batchRef.id, stock }
}
