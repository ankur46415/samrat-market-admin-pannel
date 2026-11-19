import {
  Timestamp,
  addDoc,
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  updateDoc,
  where,
  type DocumentData,
  type Firestore,
} from "firebase/firestore"
import { col } from "@/lib/account-mode"
import type { BatchModel } from "@/lib/features/inventory/models/batch-model"
import type { ProductModel } from "@/lib/features/inventory/models/product-model"
import { NO_EXPIRY_BATCH_DATE, isNoExpiryBatch } from "@/lib/inventory/no-expiry-batch"
import { normalizeProductUnit } from "@/lib/stock"

/** Fields stored on each `products/{id}` document (aligned with pre-batch inventory docs). */
export type ProductWithBatchInput = {
  name: string
  barcode: string
  rack: string
  tag: string
  status: string
  price: number
  category: string
  costPrice: number
  totalCost?: number
  unit: string
  minStock: number
  brand?: string
  supplierName?: string
  supplierContact?: string
  expiryDate?: Date | null
  quantity?: number
  noExpiry?: boolean
  imageUrl?: string
  mrp?: number
  discountPercent?: number
  gstPercent?: number
  ownerAccountTag?: string
} & OrderRefFields

/** Order Management order this stock came from. */
export type OrderRefFields = {
  orderId?: string
  orderGroupId?: string
  orderGroupName?: string
}

/** Firestore fields for an order ref; clears all three when `orderId` is empty. */
export function orderRefPayload(fields: OrderRefFields): Record<string, string | null> {
  const orderId = fields.orderId?.trim() ?? ""
  if (!orderId) return { orderId: null, orderGroupId: null, orderGroupName: null }
  return {
    orderId,
    orderGroupId: fields.orderGroupId?.trim() || null,
    orderGroupName: fields.orderGroupName?.trim() || null,
  }
}

export class InventoryBatchService {
  constructor(private readonly db: Firestore) {}

  private async sumBatchQuantities(productId: string): Promise<number> {
    const snap = await getDocs(collection(this.db, col("products"), productId, "batches"))
    return snap.docs.reduce((sum, b) => {
      const q = Number((b.data() as Record<string, unknown>).quantity ?? 0)
      return sum + (Number.isFinite(q) ? q : 0)
    }, 0)
  }

  private productDocPayload(fields: {
    name: string
    barcode: string
    rack: string
    tag: string
    status: string
    price: number
    category: string
    costPrice: number
    totalCost?: number
    unit: string
    minStock: number
    stock: number
    brand?: string
    supplierName?: string
    supplierContact?: string
    productExpiry?: Date
    mrp?: number
    discountPercent?: number
    gstPercent?: number
    imageUrl?: string
  } & OrderRefFields): Record<string, unknown> {
    const unitStr = normalizeProductUnit(fields.unit)
    const rack = fields.rack.trim()
    const tag = fields.tag.trim()
    const status = fields.status.trim()
    const d: Record<string, unknown> = {
      name: fields.name.trim(),
      barcode: fields.barcode.trim(),
      price: fields.price,
      category: fields.category.trim(),
      costPrice: fields.costPrice,
      ...(fields.totalCost != null &&
      Number.isFinite(fields.totalCost) &&
      fields.totalCost >= 0
        ? { totalCost: fields.totalCost }
        : {}),
      unit: unitStr,
      units: unitStr,
      rack,
      tag,
      status,
      minStock: Math.max(0, Math.floor(Number(fields.minStock) || 0)),
      stock: fields.stock,
      updatedAt: Timestamp.now(),
    }
    if (fields.productExpiry) {
      d.expiry = Timestamp.fromDate(fields.productExpiry)
    }
    if (fields.mrp != null && Number.isFinite(fields.mrp) && fields.mrp > 0) {
      d.mrp = fields.mrp
    }
    const disc = Number(fields.discountPercent)
    if (Number.isFinite(disc) && disc > 0) {
      d.discountPercent = Math.min(100, Math.max(0, Math.round(disc * 100) / 100))
    }
    const gst = Number(fields.gstPercent)
    if (Number.isFinite(gst) && gst >= 0) {
      d.gstPercent = Math.round(gst * 10) / 10
    }
    const b = fields.brand?.trim()
    if (b) d.brand = b
    const sn = fields.supplierName?.trim()
    if (sn) d.supplierName = sn
    const sc = fields.supplierContact?.trim()
    if (sc) d.supplierContact = sc
    const imageUrl = fields.imageUrl?.trim()
    if (imageUrl) d.imageUrl = imageUrl
    if (fields.orderId?.trim()) Object.assign(d, orderRefPayload(fields))
    return d
  }

  private async insertFullProduct(fields: {
    name: string
    barcode: string
    rack: string
    tag: string
    status: string
    price: number
    category: string
    costPrice: number
    unit: string
    minStock: number
    brand?: string
    supplierName?: string
    supplierContact?: string
    productExpiry?: Date
    stock: number
    mrp?: number
    discountPercent?: number
    imageUrl?: string
  } & OrderRefFields): Promise<string> {
    const now = Timestamp.now()
    const ref = await addDoc(collection(this.db, col("products")), {
      ...this.productDocPayload(fields),
      createdAt: now,
    })
    return ref.id
  }

  async getProductByBarcode(barcode: string, mrp?: number): Promise<ProductModel | null> {
    const q = query(
      collection(this.db, col("products")),
      where("barcode", "==", barcode.trim())
    )
    const snap = await getDocs(q)
    if (snap.empty) return null

    let docSnap = snap.docs[0]
    if (mrp != null && Number.isFinite(mrp) && mrp > 0) {
      const targetMrp = mrp
      const matched = snap.docs.find((d) => {
        const data = d.data() as Record<string, unknown>
        const m = Number(data.mrp ?? 0)
        return Number.isFinite(m) && m === targetMrp
      })
      if (!matched) return null
      docSnap = matched
    } else if (snap.docs.length > 1) {
      const withoutMrp = snap.docs.filter((d) => {
        const m = Number((d.data() as Record<string, unknown>).mrp ?? 0)
        return !Number.isFinite(m) || m <= 0
      })
      if (withoutMrp.length === 1) {
        docSnap = withoutMrp[0]!
      } else if (withoutMrp.length === 0) {
        return null
      } else {
        docSnap = withoutMrp[0]!
      }
    }

    const data = docSnap.data() as Record<string, unknown>
    return {
      id: docSnap.id,
      name: String(data.name ?? ""),
      barcode: String(data.barcode ?? ""),
      price: Number(data.price ?? 0),
      createdAt: (data.createdAt as Timestamp | undefined)?.toDate?.() ?? new Date(),
    }
  }

  async addBatch({
    productId,
    batch,
  }: {
    productId: string
    batch: BatchModel
  }): Promise<void> {
    await addDoc(collection(this.db, col("products"), productId, "batches"), {
      expiryDate: Timestamp.fromDate(batch.expiryDate),
      quantity: batch.quantity,
      ...(batch.noExpiry ? { noExpiry: true } : {}),
      createdAt: Timestamp.now(),
    })
  }

  async addOrUpdateProductWithBatch(
    input: ProductWithBatchInput
  ): Promise<{ existingProduct: boolean; productId: string }> {
    const {
      name,
      barcode,
      rack,
      tag,
      status,
      price,
      category,
      costPrice,
      unit,
      minStock,
      brand,
      supplierName,
      supplierContact,
      expiryDate,
      quantity,
      noExpiry,
    } = input
    const normalizedBarcode = barcode.trim()
    const qty = Math.max(0, Math.floor(Number(quantity) || 0))
    const hasExpiryDate =
      expiryDate instanceof Date && !Number.isNaN(expiryDate.getTime())
    const hasExpiryBatch = hasExpiryDate && qty > 0
    const hasNoExpiryBatch = noExpiry === true && qty > 0 && !hasExpiryDate
    const hasBatch = hasExpiryBatch || hasNoExpiryBatch
    const existing = await this.getProductByBarcode(normalizedBarcode, input.mrp)

    const resolvedTotalCost =
      input.totalCost != null && Number.isFinite(input.totalCost) && input.totalCost >= 0
        ? input.totalCost
        : qty > 0
          ? qty * costPrice
          : undefined

    const payloadFields = {
      name,
      barcode: normalizedBarcode,
      rack: rack.trim(),
      tag,
      status,
      price,
      category,
      costPrice,
      totalCost: resolvedTotalCost,
      unit,
      minStock,
      brand,
      supplierName,
      supplierContact,
      productExpiry: hasExpiryBatch ? expiryDate! : undefined,
      mrp: input.mrp,
      discountPercent: input.discountPercent,
      gstPercent: input.gstPercent,
      imageUrl: input.imageUrl,
      orderId: input.orderId,
      orderGroupId: input.orderGroupId,
      orderGroupName: input.orderGroupName,
    }

    if (existing?.id) {
      if (hasExpiryBatch) {
        await this.addBatch({
          productId: existing.id,
          batch: {
            expiryDate: expiryDate!,
            quantity: qty,
            createdAt: new Date(),
          },
        })
      } else if (hasNoExpiryBatch) {
        await this.addBatch({
          productId: existing.id,
          batch: {
            expiryDate: NO_EXPIRY_BATCH_DATE,
            quantity: qty,
            createdAt: new Date(),
            noExpiry: true,
          },
        })
      }
      const totalStock = await this.sumBatchQuantities(existing.id)
      await updateDoc(
        doc(this.db, col("products"), existing.id),
        {
          ...this.productDocPayload({
            ...payloadFields,
            stock: totalStock,
          }),
        } as DocumentData
      )
      return { existingProduct: true, productId: existing.id }
    }

    const productId = await this.insertFullProduct({
      ...payloadFields,
      stock: hasBatch ? qty : 0,
    })

    if (hasExpiryBatch) {
      await this.addBatch({
        productId,
        batch: {
          expiryDate: expiryDate!,
          quantity: qty,
          createdAt: new Date(),
        },
      })
    } else if (hasNoExpiryBatch) {
      await this.addBatch({
        productId,
        batch: {
          expiryDate: NO_EXPIRY_BATCH_DATE,
          quantity: qty,
          createdAt: new Date(),
          noExpiry: true,
        },
      })
    }

    return { existingProduct: false, productId }
  }

  async getBatchesSortedByExpiry(productId: string): Promise<BatchModel[]> {
    const q = query(
      collection(this.db, col("products"), productId, "batches"),
      orderBy("expiryDate", "asc")
    )
    const snap = await getDocs(q)
    return snap.docs.map((doc) => {
      const data = doc.data() as Record<string, unknown>
      return {
        id: doc.id,
        expiryDate: (data.expiryDate as Timestamp | undefined)?.toDate?.() ?? new Date(),
        quantity: Number(data.quantity ?? 0),
        createdAt: (data.createdAt as Timestamp | undefined)?.toDate?.() ?? new Date(),
        ...(isNoExpiryBatch(data) ? { noExpiry: true } : {}),
      }
    })
  }
}

