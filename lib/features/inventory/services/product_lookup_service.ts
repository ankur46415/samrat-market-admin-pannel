import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  where,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { productFromData } from "@/lib/inventory/product-from-doc"
import type { Product } from "@/lib/types"
import { barcodeQueryValues, normalizeScannedBarcode } from "@/lib/stock"
import {
  cachedToProduct,
  loadProductCache,
  lookupProductFromIdb,
} from "@/lib/offline/product-cache"

const LOOKUP_TIMEOUT_MS = 12_000

function withLookupTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(
        () =>
          reject(
            new Error(
              `${label} timed out. Check internet connection, then try again (or use offline cache after an admin has opened inventory once).`
            )
          ),
        LOOKUP_TIMEOUT_MS
      )
    }),
  ])
}

/** Barcode, normalized barcode, or Firestore product document id. Falls back to IndexedDB cache. */
export async function lookupProductByScanCode(code: string, mrp?: number): Promise<Product | null> {
  const trimmed = code.trim()
  if (!trimmed) return null
  const normalized = normalizeScannedBarcode(trimmed) || trimmed

  const fromDoc = async (productId: string): Promise<Product | null> => {
    const snap = await getDoc(doc(db, col("products"), productId))
    if (!snap.exists()) return null
    const data = snap.data() as Record<string, unknown>
    if (mrp != null && Number.isFinite(mrp) && mrp > 0) {
      const docMrp = Number(data.mrp ?? 0)
      if (docMrp !== mrp) return null
    }
    return productFromData(snap.id, data)
  }

  const fromBarcodeField = async (value: string): Promise<Product | null> => {
    const q = query(
      collection(db, col("products")),
      where("barcode", "==", value)
    )
    const snap = await getDocs(q)
    if (snap.empty) return null
    let d = snap.docs[0]!
    if (mrp != null && Number.isFinite(mrp) && mrp > 0) {
      const matched = snap.docs.find((docItem) => {
        const m = Number((docItem.data() as Record<string, unknown>).mrp ?? 0)
        return Number.isFinite(m) && m === mrp
      })
      if (!matched) return null
      d = matched
    } else if (snap.docs.length > 1) {
      const withoutMrp = snap.docs.filter((docItem) => {
        const m = Number((docItem.data() as Record<string, unknown>).mrp ?? 0)
        return !Number.isFinite(m) || m <= 0
      })
      if (withoutMrp.length === 1) {
        d = withoutMrp[0]!
      } else if (withoutMrp.length === 0) {
        return null
      } else {
        d = withoutMrp[0]!
      }
    }
    return productFromData(d.id, d.data() as Record<string, unknown>)
  }

  try {
    let product = await withLookupTimeout(fromBarcodeField(normalized), "Product lookup")
    if (product) return product
    if (normalized !== trimmed) {
      product = await withLookupTimeout(fromBarcodeField(trimmed), "Product lookup")
      if (product) return product
    }

    if (/^[a-zA-Z0-9]{10,28}$/.test(trimmed)) {
      product = await withLookupTimeout(fromDoc(trimmed), "Product lookup")
      if (product) return product
    }
  } catch (err) {
    console.warn("lookupProductByScanCode: Firestore failed, trying offline cache", err)
  }

  const cachedRef = await lookupProductFromIdb(trimmed)
  if (!cachedRef?.id) return null
  const rows = await loadProductCache()
  let full = rows.find((row) => row.id === cachedRef.id)
  if (mrp != null && Number.isFinite(mrp) && mrp > 0) {
    const matched = rows.find(
      (row) => (row.barcode === trimmed || row.barcode === normalized) && row.mrp === mrp
    )
    if (matched) full = matched
    else if (full && full.mrp !== mrp) return null
  }
  if (full) return cachedToProduct(full)
  return cachedToProduct({
    id: cachedRef.id,
    name: cachedRef.name,
    barcode: cachedRef.barcode,
    barcodeKeys: cachedRef.barcodeKeys,
    price: cachedRef.price,
    mrp: cachedRef.mrp,
    discountPercent: cachedRef.discountPercent,
    stock: 0,
    unit: "pcs",
    category: "",
  })
}

/** True if any live catalog row already uses this barcode (any MRP). */
export async function hasLiveProductWithBarcode(code: string): Promise<boolean> {
  const trimmed = code.trim()
  if (!trimmed) return false
  const normalized = normalizeScannedBarcode(trimmed) || trimmed

  try {
    const seen = new Set<string>()
    for (const value of barcodeQueryValues(normalized)) {
      const snap = await getDocs(
        query(collection(db, col("products")), where("barcode", "==", value))
      )
      for (const d of snap.docs) {
        if (!seen.has(d.id)) {
          seen.add(d.id)
          return true
        }
      }
    }

    if (/^[a-zA-Z0-9]{10,28}$/.test(trimmed)) {
      const byId = await getDoc(doc(db, col("products"), trimmed))
      if (byId.exists()) return true
    }
  } catch (err) {
    console.warn("hasLiveProductWithBarcode: Firestore failed, trying cache", err)
  }

  const rows = await loadProductCache()
  const cleaned = normalized
  return rows.some(
    (row) =>
      row.barcode === trimmed ||
      row.barcode === cleaned ||
      row.id === trimmed ||
      row.id === cleaned
  )
}
