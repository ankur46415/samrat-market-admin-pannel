import type { LooseBillingLine, LooseProduct } from "@/lib/features/loose-items/models"

export function roundMoney(n: number): number {
  return Math.round((Number(n) || 0) * 100) / 100
}

export function roundKg(n: number): number {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

export function roundGrams(n: number): number {
  return Math.round((Number(n) || 0) * 1000) / 1000
}

export function formatInr(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(roundMoney(amount))
}

export function formatKg(kg: number): string {
  const rounded = roundKg(kg)
  return `${rounded.toLocaleString("en-IN", { minimumFractionDigits: 0, maximumFractionDigits: 3 })} kg`
}

/** Total = (grams / 1000) × rate per kg. GST is stored on the line and is not added on top. */
export function looseAmount(ratePerKg: number, weightGrams: number): number {
  return roundMoney((weightGrams / 1000) * ratePerKg)
}

export function kgFromGrams(grams: number): number {
  return roundKg(grams / 1000)
}

export function gramsFromKg(kg: number): number {
  return roundGrams(kg * 1000)
}

export function formatSyncedKg(grams: number): string {
  return (grams / 1000).toFixed(3)
}

export function formatSyncedGrams(kg: number): string {
  const grams = kg * 1000
  return Number.isInteger(grams) ? String(grams) : String(roundGrams(grams))
}

export function parseDraftDecimal(raw: string): number | null {
  const text = raw.trim()
  if (!/^\d*\.?\d*$/.test(text) || text === "" || text === ".") return null
  const n = Number(text)
  if (!Number.isFinite(n) || n < 0) return null
  return n
}

export function parsePositiveDecimal(raw: string): number | null {
  const n = parseDraftDecimal(raw)
  if (n == null || n <= 0) return null
  return n
}

export function looseLineFromWeight(
  product: Pick<LooseProduct, "id" | "name" | "barcode" | "ratePerKg" | "gstPercent">,
  weightGrams: number
): LooseBillingLine {
  const grams = roundGrams(weightGrams)
  if (!(grams > 0)) throw new Error("Weight must be greater than zero")
  const ratePerKg = roundMoney(product.ratePerKg)
  return {
    lineKey: `${product.id}_${grams}_${ratePerKg}_${Date.now().toString(36)}`,
    productId: product.id,
    productName: product.name,
    barcode: product.barcode,
    weightGrams: grams,
    weightKg: kgFromGrams(grams),
    unit: "kg",
    ratePerKg,
    amount: looseAmount(ratePerKg, grams),
    gstPercent: product.gstPercent,
  }
}

export function isLowStock(stockKg: number, minStockKg: number | null): boolean {
  if (minStockKg == null || !Number.isFinite(minStockKg)) return false
  return stockKg <= minStockKg
}

export type StockDeductionState = {
  stockKg: number
  appliedKeys: ReadonlySet<string>
}

export type StockDeductionResult = {
  stockKg: number
  appliedKeys: ReadonlySet<string>
  applied: boolean
}

/**
 * Deduct once per sale line key. A second call with the same key does nothing.
 * Cancelled entries never reach this function.
 */
export function applyStockDeduction(
  state: StockDeductionState,
  key: string,
  weightKg: number
): StockDeductionResult {
  const cleanKey = key.trim()
  if (!cleanKey) throw new Error("Sale line key is required")
  const kg = roundKg(weightKg)
  if (!(kg > 0)) throw new Error("Weight must be greater than zero")
  if (state.appliedKeys.has(cleanKey)) {
    return { stockKg: state.stockKg, appliedKeys: state.appliedKeys, applied: false }
  }
  const nextKeys = new Set(state.appliedKeys)
  nextKeys.add(cleanKey)
  return {
    stockKg: roundKg(state.stockKg - kg),
    appliedKeys: nextKeys,
    applied: true,
  }
}
