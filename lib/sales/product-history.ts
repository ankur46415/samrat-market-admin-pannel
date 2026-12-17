import { barcodesLooseMatch } from "@/lib/stock"
import type { Product, Sale, SaleItem } from "@/lib/types"
import { saleLineProfitDetail } from "@/lib/sales/sale-profit"

export type ProductHistoryRow = {
  key: string
  productName: string
  barcode: string
  mrp: number | null
  quantity: number
  sellAmount: number
  profit: number
  billCount: number
}

function compact(value: string): string {
  return value.trim().toLowerCase()
}

function productForLine(item: SaleItem, products: Product[]): Product | undefined {
  const byId = products.find((product) => product.id === item.productId)
  if (byId) return byId
  const code = item.barcode || item.productId
  return products.find(
    (product) =>
      barcodesLooseMatch(product.barcode, code) || barcodesLooseMatch(product.id, code)
  )
}

function lineMatchesQuery(item: SaleItem, query: string, products: Product[]): boolean {
  const q = compact(query)
  if (q.length < 2) return false
  const name = compact(item.productName)
  const barcode = item.barcode?.trim() ?? ""
  const productId = item.productId.trim()
  if (name.includes(q)) return true
  if (barcode && (barcode.toLowerCase().includes(q) || barcodesLooseMatch(barcode, query))) return true
  if (productId && (productId.toLowerCase().includes(q) || barcodesLooseMatch(productId, query))) {
    return true
  }
  return products.some((product) => {
    const catalogHit =
      compact(product.name).includes(q) ||
      barcodesLooseMatch(product.barcode, query) ||
      barcodesLooseMatch(product.id, query)
    if (!catalogHit) return false
    return (
      product.id === item.productId ||
      barcodesLooseMatch(product.barcode, barcode || productId) ||
      compact(product.name) === name
    )
  })
}

/** One row per product and MRP for the bills already filtered by date. */
export function productHistoryRows(
  sales: Sale[],
  products: Product[],
  query: string
): ProductHistoryRow[] {
  const text = query.trim()
  if (text.length < 2) return []

  const groups = new Map<string, ProductHistoryRow & { bills: Set<string> }>()
  for (const sale of sales) {
    for (const item of sale.items) {
      if (!lineMatchesQuery(item, text, products)) continue
      const product = productForLine(item, products)
      const detail = saleLineProfitDetail(item, product)
      const barcode = (item.barcode || product?.barcode || "").trim()
      const mrp = detail.mrpUnit ?? null
      const name = item.productName.trim() || product?.name || "Product"
      const key = `${barcode || name.toLowerCase()}|${mrp ?? "none"}`
      const existing = groups.get(key)
      if (existing) {
        existing.quantity += detail.quantity
        existing.sellAmount += detail.sellAmount
        existing.profit += detail.profit
        existing.bills.add(sale.id)
        existing.billCount = existing.bills.size
      } else {
        groups.set(key, {
          key,
          productName: name,
          barcode,
          mrp,
          quantity: detail.quantity,
          sellAmount: detail.sellAmount,
          profit: detail.profit,
          billCount: 1,
          bills: new Set([sale.id]),
        })
      }
    }
  }

  return [...groups.values()]
    .map(({ bills: _bills, ...row }) => row)
    .sort((a, b) => b.sellAmount - a.sellAmount || a.productName.localeCompare(b.productName))
}
