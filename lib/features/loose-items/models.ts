/** Isolated loose-item records. These types are not used by packaged-product billing. */

export const LOOSE_PRODUCTS_COLLECTION = "loose_products"
export const LOOSE_RATE_HISTORY_COLLECTION = "loose_rate_history"
export const LOOSE_STOCK_LEDGER_COLLECTION = "loose_stock_ledger"
export const LOOSE_SALE_LINES_COLLECTION = "loose_sale_lines"

export const LOOSE_CATEGORIES = [
  "Sugar & Jaggery",
  "Pulses",
  "Rice & Grains",
  "Flour & Atta",
  "Spices",
  "Oil & Ghee",
  "Dry Fruits",
  "Other",
] as const

export type LooseItemStatus = "active" | "inactive"

export interface LooseProduct {
  id: string
  name: string
  category: string
  barcode: string
  ratePerKg: number
  gstPercent: number
  stockKg: number
  minStockKg: number | null
  status: LooseItemStatus
  createdAt: string
  updatedAt: string
}

export interface LooseProductInput {
  name: string
  category: string
  barcode: string
  ratePerKg: number
  gstPercent: number
  stockKg?: number
  minStockKg?: number | null
  status?: LooseItemStatus
}

export interface LooseRateHistoryEntry {
  id: string
  productId: string
  productName: string
  previousRatePerKg: number | null
  ratePerKg: number
  changedAt: string
}

/** Snapshot written with a completed loose line. Later rate edits do not change this. */
export interface LooseBillingLine {
  lineKey: string
  productId: string
  productName: string
  barcode: string
  weightGrams: number
  weightKg: number
  unit: "kg"
  ratePerKg: number
  amount: number
  gstPercent: number
}

export interface LooseSaleLineRecord extends LooseBillingLine {
  id: string
  saleId: string
  createdAt: string
}
