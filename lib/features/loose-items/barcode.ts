import { normalizeScannedBarcode } from "@/lib/stock"

const IN_STORE_PREFIX = "29"

export function normalizeLooseBarcode(raw: string): string {
  return normalizeScannedBarcode(raw).replace(/\s+/g, "")
}

export function looseBarcodeError(raw: string): string | null {
  const barcode = normalizeLooseBarcode(raw)
  if (!barcode) return "Barcode is required"
  if (barcode.includes("/")) return "Barcode cannot contain /"
  if (barcode.length < 4 || barcode.length > 32) return "Barcode must be 4 to 32 characters"
  return null
}

/** Numeric in-store barcode. Prefix 29 is the retail range for store-assigned codes. */
export function generateLooseBarcode(now = Date.now(), random = Math.floor(Math.random() * 1000)): string {
  const timePart = String(now).slice(-8)
  const randomPart = String(Math.abs(random) % 1000).padStart(3, "0")
  return `${IN_STORE_PREFIX}${timePart}${randomPart}`.slice(0, 13)
}
