import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  Timestamp,
  where,
  writeBatch,
} from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { mapPool } from "@/lib/async-map-pool"
import { convertTimestamp, productFromData } from "@/lib/inventory/product-from-doc"
import { isNoExpiryBatch } from "@/lib/inventory/no-expiry-batch"
import { findProductsByBarcode } from "@/lib/features/inventory/services/stock_inward_service"
import { moveProductToDraftList } from "@/lib/features/inventory/services/draft_product_service"
import { clampDiscountPercent, discountedUnitPrice } from "@/lib/billing/line-discount"
import { normalizeProductUnit } from "@/lib/stock"
import type { Product, ProductBatch } from "@/lib/types"

async function withBatches(id: string, data: Record<string, unknown>): Promise<Product> {
  try {
    const batchesSnap = await getDocs(collection(db, col("products"), id, "batches"))
    const batchList: ProductBatch[] = batchesSnap.docs.map((batchDoc) => {
      const batch = batchDoc.data() as Record<string, unknown>
      return {
        id: batchDoc.id,
        quantity: Number.isFinite(Number(batch.quantity)) ? Number(batch.quantity) : 0,
        expiryDate: convertTimestamp(batch.expiryDate),
        createdAt: convertTimestamp(batch.createdAt),
        ...(isNoExpiryBatch(batch) ? { noExpiry: true } : {}),
      }
    })
    batchList.sort((a, b) => a.expiryDate.getTime() - b.expiryDate.getTime())
    const totalStock = batchList.reduce((sum, batch) => sum + batch.quantity, 0)
    return productFromData(id, { ...data, __totalStock: totalStock, __batches: batchList })
  } catch {
    return productFromData(id, data)
  }
}

async function loadByIds(ids: string[]): Promise<Product[]> {
  const unique = [...new Set(ids.filter(Boolean))]
  const loaded = await mapPool(unique, 8, async (productId) => {
    const snap = await getDoc(doc(db, col("products"), productId))
    if (!snap.exists()) return null
    return withBatches(snap.id, snap.data() as Record<string, unknown>)
  })
  return loaded.filter((product): product is Product => product != null)
}

function nameSearchPrefixes(raw: string): string[] {
  const text = raw.trim()
  if (!text) return []
  const lower = text.toLowerCase()
  const upper = text.toUpperCase()
  const titled = lower.charAt(0).toUpperCase() + lower.slice(1)
  return [...new Set([text, lower, upper, titled])]
}

async function searchByName(raw: string): Promise<Product[]> {
  const found = new Map<string, Record<string, unknown>>()
  for (const prefix of nameSearchPrefixes(raw)) {
    const snap = await getDocs(
      query(
        collection(db, col("products")),
        where("name", ">=", prefix),
        where("name", "<=", `${prefix}\uf8ff`),
        limit(20)
      )
    )
    for (const item of snap.docs) found.set(item.id, item.data() as Record<string, unknown>)
  }
  const rows = [...found.entries()].slice(0, 20)
  return mapPool(rows, 8, ([id, data]) => withBatches(id, data))
}

export async function searchInventoryByBarcode(code: string): Promise<Product[]> {
  const matches = await findProductsByBarcode(code)
  const loaded = await loadByIds(matches.map((item) => item.id))
  return loaded.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

/** Load only products that match a name prefix or a barcode. */
export async function searchInventoryProducts(text: string): Promise<Product[]> {
  const q = text.trim()
  if (q.length < 2) return []
  const byId = new Map<string, Product>()
  for (const product of await searchByName(q)) byId.set(product.id, product)
  if (/\d/.test(q)) {
    for (const product of await searchInventoryByBarcode(q)) byId.set(product.id, product)
  }
  return [...byId.values()].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: "base" })
  )
}

/** Used only when the user explicitly exports every product. */
export async function loadAllInventoryProductsForExport(): Promise<Product[]> {
  const snap = await getDocs(collection(db, col("products")))
  const loaded = await mapPool(snap.docs, 8, (item) =>
    withBatches(item.id, item.data() as Record<string, unknown>)
  )
  return loaded.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" }))
}

export async function loadInventoryRegistryNames(collectionName: string): Promise<string[]> {
  const snap = await getDocs(collection(db, col(collectionName)))
  return snap.docs
    .map((item) => String((item.data() as { name?: unknown }).name ?? "").trim())
    .filter(Boolean)
    .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }))
}

export async function deleteInventoryProduct(id: string): Promise<void> {
  await deleteDoc(doc(db, col("products"), id))
}

export async function bulkUpdateInventoryCategory(ids: string[], category: string): Promise<void> {
  const nextCategory = category.trim()
  if (!nextCategory || ids.length === 0) return
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db)
    const now = Timestamp.now()
    for (const id of ids.slice(i, i + 450)) {
      batch.update(doc(db, col("products"), id), { category: nextCategory, updatedAt: now })
    }
    await batch.commit()
  }
}

export async function bulkUpdateInventoryFields(
  ids: string[],
  patch: { tag?: string; brand?: string; discountPercent?: number },
  catalog: Product[]
): Promise<void> {
  if (ids.length === 0) return
  const hasTag = patch.tag !== undefined
  const hasBrand = patch.brand !== undefined
  const hasDiscount = patch.discountPercent !== undefined
  if (!hasTag && !hasBrand && !hasDiscount) return

  const byId = new Map(catalog.map((product) => [product.id, product]))
  for (let i = 0; i < ids.length; i += 450) {
    const batch = writeBatch(db)
    const now = Timestamp.now()
    for (const id of ids.slice(i, i + 450)) {
      const updates: Record<string, unknown> = { updatedAt: now }
      if (hasTag) updates.tag = patch.tag!.trim()
      if (hasBrand) updates.brand = patch.brand!.trim()
      if (hasDiscount) {
        const disc = clampDiscountPercent(patch.discountPercent!)
        updates.discountPercent = disc
        const product = byId.get(id)
        if (product?.mrp != null && product.mrp > 0) {
          updates.price = discountedUnitPrice(product.mrp, disc)
        }
      }
      batch.update(doc(db, col("products"), id), updates)
    }
    await batch.commit()
  }
}

export async function moveInventoryToDraft(productId: string): Promise<string> {
  return moveProductToDraftList(db, productId)
}

export async function bulkMoveInventoryToDraft(
  ids: string[]
): Promise<{ moved: number; failed: { id: string; message: string }[] }> {
  const failed: { id: string; message: string }[] = []
  let moved = 0
  for (const id of ids) {
    try {
      await moveProductToDraftList(db, id)
      moved += 1
    } catch (err) {
      failed.push({
        id,
        message: err instanceof Error ? err.message : "Failed to move",
      })
    }
  }
  return { moved, failed }
}

export async function bulkAddInventoryProducts(
  productsData: Omit<Product, "id" | "createdAt" | "updatedAt" | "batches">[]
): Promise<void> {
  const batch = writeBatch(db)
  productsData.forEach((product) => {
    const docRef = doc(collection(db, col("products")))
    const unit = normalizeProductUnit(product.unit)
    batch.set(docRef, {
      ...product,
      unit,
      units: unit,
      createdAt: Timestamp.now(),
      updatedAt: Timestamp.now(),
    })
  })
  await batch.commit()
}
