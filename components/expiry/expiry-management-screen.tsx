"use client"

import { useEffect, useMemo, useState } from "react"
import { format } from "date-fns"
import { collection, getDocs, query, where, type QueryDocumentSnapshot } from "firebase/firestore"
import { Loader2, Search } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Input } from "@/components/ui/input"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { InventoryFieldSelect } from "@/components/inventory/inventory-field-select"
import { useAccountModeScope } from "@/components/account-mode-provider"
import { useDropdownRegistryNames } from "@/hooks/use-dropdown-registry-names"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { mapPool } from "@/lib/async-map-pool"
import { isNoExpiryBatch } from "@/lib/inventory/no-expiry-batch"
import { convertTimestamp, productFromData } from "@/lib/inventory/product-from-doc"
import type { Product, ProductBatch } from "@/lib/types"

const WINDOWS = [
  { days: 3, label: "Next 3 days" },
  { days: 7, label: "Next 7 days" },
  { days: 15, label: "Next 15 days" },
  { days: 30, label: "Next 30 days" },
] as const

type WindowDays = (typeof WINDOWS)[number]["days"]

function startOfDay(date: Date): Date {
  const next = new Date(date)
  next.setHours(0, 0, 0, 0)
  return next
}

function windowEnd(days: number): Date {
  const end = startOfDay(new Date())
  end.setDate(end.getDate() + days)
  end.setHours(23, 59, 59, 999)
  return end
}

function isRealExpiry(date: Date): boolean {
  return !Number.isNaN(date.getTime()) && date.getFullYear() < 9000
}

/** Soonest real batch expiry, otherwise the product expiry date. */
function productExpiryDate(product: Product): Date | null {
  const dated = (product.batches ?? []).filter(
    (batch) => !batch.noExpiry && isRealExpiry(batch.expiryDate)
  )
  const withStock = dated.filter((batch) => batch.quantity > 0)
  const pool = withStock.length > 0 ? withStock : dated
  if (pool.length > 0) {
    return pool.reduce((soonest, batch) =>
      batch.expiryDate.getTime() < soonest.getTime() ? batch.expiryDate : soonest
    , pool[0].expiryDate)
  }
  if (!product.expiry) return null
  const parsed = new Date(product.expiry)
  return isRealExpiry(parsed) ? parsed : null
}

function inNextDays(expiry: Date, days: number, today: Date): boolean {
  const day = startOfDay(expiry)
  return day.getTime() >= today.getTime() && day.getTime() <= windowEnd(days).getTime()
}

function daysFromToday(expiry: Date, today: Date): number {
  return Math.round((startOfDay(expiry).getTime() - today.getTime()) / 86_400_000)
}

function formatMrp(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2,
  }).format(amount)
}

async function productsForFilter(category: string, tag: string): Promise<Product[]> {
  const field = category ? "category" : "tag"
  const value = category || tag
  const snap = await getDocs(query(collection(db, col("products")), where(field, "==", value)))
  const docs = snap.docs.filter((item) => {
    const data = item.data() as Record<string, unknown>
    if (category && String(data.category ?? "").trim() !== category) return false
    if (tag && String(data.tag ?? "").trim() !== tag) return false
    return true
  })
  return mapPool(docs, 8, loadProductWithBatches)
}

async function loadProductWithBatches(docSnap: QueryDocumentSnapshot): Promise<Product> {
  const data = docSnap.data() as Record<string, unknown>
  try {
    const batchesSnap = await getDocs(collection(db, col("products"), docSnap.id, "batches"))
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
    return productFromData(docSnap.id, { ...data, __batches: batchList })
  } catch {
    return productFromData(docSnap.id, data)
  }
}

export function ExpiryManagementScreen() {
  const accountMode = useAccountModeScope()
  const { names: categoryOptions } = useDropdownRegistryNames("product_categories")
  const { names: tagOptions } = useDropdownRegistryNames("product_tags")
  const [category, setCategory] = useState("")
  const [tag, setTag] = useState("")
  const [search, setSearch] = useState("")
  const [windowDays, setWindowDays] = useState<WindowDays | null>(null)
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const today = useMemo(() => startOfDay(new Date()), [])
  const hasFilter = Boolean(category || tag)

  useEffect(() => {
    if (!hasFilter) {
      setProducts([])
      setLoading(false)
      setError(null)
      return
    }
    let cancelled = false
    setLoading(true)
    setError(null)
    productsForFilter(category, tag)
      .then((rows) => {
        if (!cancelled) setProducts(rows)
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setProducts([])
          setError(err instanceof Error ? err.message : "Could not load products")
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [accountMode, category, tag, hasFilter])

  const tagged = useMemo(() => {
    return products.filter((product) => productExpiryDate(product) != null)
  }, [products])

  const counts = useMemo(() => {
    const next = { 3: 0, 7: 0, 15: 0, 30: 0 }
    for (const product of tagged) {
      if (product.stock <= 0) continue
      const expiry = productExpiryDate(product)
      if (!expiry) continue
      for (const window of WINDOWS) {
        if (inNextDays(expiry, window.days, today)) next[window.days] += 1
      }
    }
    return next
  }, [tagged, today])

  const searchText = search.trim().toLowerCase()

  const rows = useMemo(() => {
    return products
      .map((product) => ({ product, expiry: productExpiryDate(product) }))
      .filter((row) => {
        if (windowDays != null) {
          if (row.product.stock <= 0) return false
          if (row.expiry == null || !inNextDays(row.expiry, windowDays, today)) return false
        }
        if (!searchText) return true
        const name = row.product.name.toLowerCase()
        const barcode = (row.product.barcode ?? "").toLowerCase()
        return name.includes(searchText) || barcode.includes(searchText)
      })
      .sort((a, b) => {
        if (!a.expiry && !b.expiry) return a.product.name.localeCompare(b.product.name)
        if (!a.expiry) return 1
        if (!b.expiry) return -1
        return a.expiry.getTime() - b.expiry.getTime()
      })
  }, [products, windowDays, today, searchText])

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Expiry Management</h1>
        <p className="text-sm text-muted-foreground">
          Select a category or a tag first. Only that selection is loaded. Day boxes then narrow the same list.
        </p>
      </div>

      <Card>
        <CardContent className="grid gap-3 pt-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-sm font-medium">Search product</p>
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by name or barcode in this category / tag"
                className="pl-8"
              />
            </div>
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Category</p>
            <InventoryFieldSelect
              value={category}
              onChange={setCategory}
              options={categoryOptions}
              placeholder="Select category"
              emptyLabel="Select category"
            />
          </div>
          <div className="space-y-1.5">
            <p className="text-sm font-medium">Tag</p>
            <InventoryFieldSelect
              value={tag}
              onChange={setTag}
              options={tagOptions}
              placeholder="Select tag"
              emptyLabel="Select tag"
            />
          </div>
        </CardContent>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">
          {hasFilter
            ? `${products.length} product${products.length === 1 ? "" : "s"} for this category / tag`
            : "Select a category or tag, then use a day box if you want."}
        </p>
        {windowDays != null ? (
          <button
            type="button"
            onClick={() => setWindowDays(null)}
            className="rounded-md border border-border bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted"
          >
            Clear day filter
          </button>
        ) : null}
      </div>

      <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {WINDOWS.map((window) => {
          const selected = windowDays === window.days
          return (
            <button
              key={window.days}
              type="button"
              onClick={() => setWindowDays(selected ? null : window.days)}
              className={`rounded-lg border px-4 py-3 text-left transition-colors ${
                selected
                  ? "border-primary bg-primary/10"
                  : "border-border bg-card hover:bg-muted/50"
              }`}
            >
              <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
                Expiring in {window.label.toLowerCase()}
              </p>
              <p className="mt-1 text-2xl font-semibold tabular-nums">{counts[window.days]}</p>
            </button>
          )
        })}
      </div>

      <Card>
        <CardHeader className="pb-2">
          <CardTitle className="text-base">
            {windowDays == null ? "All products for this category / tag" : `Expiring in next ${windowDays} days`}
          </CardTitle>
          <CardDescription>
            {rows.length} product{rows.length === 1 ? "" : "s"}
            {category ? ` · ${category}` : ""}
            {tag ? ` · ${tag}` : ""}
          </CardDescription>
        </CardHeader>
        <CardContent className="px-0">
          {loading ? (
            <div className="flex items-center gap-2 px-4 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading products…
            </div>
          ) : error ? (
            <p className="px-4 py-8 text-sm text-destructive">{error}</p>
          ) : !hasFilter ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">
              Choose a category or a tag. Products load after that selection.
            </p>
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">
              {searchText ? "No product matches this search in the selected category / tag." : "No products match these filters."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Tag</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead>Expiry</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ product, expiry }) => {
                  const left = expiry ? daysFromToday(expiry, today) : null
                  return (
                    <TableRow key={product.id}>
                      <TableCell>
                        <div className="font-medium">
                          {product.name}
                          {product.mrp != null && product.mrp > 0 ? (
                            <span className="ml-1.5 font-normal text-muted-foreground">(MRP {formatMrp(product.mrp)})</span>
                          ) : null}
                        </div>
                        {product.barcode ? (
                          <div className="font-mono text-xs text-muted-foreground">{product.barcode}</div>
                        ) : null}
                      </TableCell>
                      <TableCell>{product.category || "—"}</TableCell>
                      <TableCell>{product.tag || "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        {product.stock} {product.unit}
                      </TableCell>
                      <TableCell>{expiry ? format(expiry, "dd MMM yyyy") : "—"}</TableCell>
                      <TableCell>
                        {product.stock <= 0 ? (
                          <Badge variant="outline">Out of stock</Badge>
                        ) : left == null ? (
                          "—"
                        ) : (
                          <Badge variant={left < 0 ? "destructive" : left <= 7 ? "secondary" : "outline"}>
                            {left < 0
                              ? `Expired ${Math.abs(left)} day${Math.abs(left) === 1 ? "" : "s"} ago`
                              : left === 0
                                ? "Expires today"
                                : `${left} day${left === 1 ? "" : "s"} left`}
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  )
}
