"use client"

import { useEffect, useMemo, useState } from "react"
import { format } from "date-fns"
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  Timestamp,
  updateDoc,
  where,
} from "firebase/firestore"
import { Loader2, Search } from "lucide-react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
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
import { BarcodeScannerInput } from "@/components/inventory/barcode-scanner-input"
import { findProductsByBarcode } from "@/lib/features/inventory/services/stock_inward_service"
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

type ExpiryLotRow = {
  key: string
  product: Product
  lotLabel: string
  quantity: number
  expiry: Date | null
  noExpiry: boolean
}

function productFallbackExpiry(product: Product): Date | null {
  if (!product.expiry) return null
  const parsed = new Date(product.expiry)
  return isRealExpiry(parsed) ? parsed : null
}

function lotLabel(batch: ProductBatch): string {
  const created = batch.createdAt
  const when =
    created instanceof Date && !Number.isNaN(created.getTime()) ? format(created, "dd MMM yyyy") : ""
  const shortId = batch.id.length > 8 ? batch.id.slice(-6) : batch.id
  return when ? `${when} · ${shortId}` : shortId
}

/** One row per stock lot, with that lot's own expiry. */
function expiryLotRows(product: Product): ExpiryLotRow[] {
  const batches = product.batches ?? []
  if (batches.length === 0) {
    return [
      {
        key: product.id,
        product,
        lotLabel: "—",
        quantity: product.stock,
        expiry: productFallbackExpiry(product),
        noExpiry: false,
      },
    ]
  }
  return batches.map((batch) => {
    const noExpiry = batch.noExpiry === true || !isRealExpiry(batch.expiryDate)
    return {
      key: `${product.id}-${batch.id}`,
      product,
      lotLabel: lotLabel(batch),
      quantity: batch.quantity,
      expiry: noExpiry ? null : batch.expiryDate,
      noExpiry,
    }
  })
}

function lotIsOutOfStock(row: ExpiryLotRow): boolean {
  return row.product.stock <= 0 || row.quantity <= 0
}

function toDateInputValue(date: Date): string {
  if (Number.isNaN(date.getTime()) || date.getFullYear() >= 9000) return ""
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, "0")
  const day = String(date.getDate()).padStart(2, "0")
  return `${year}-${month}-${day}`
}

function soonestLotExpiry(product: Product): Date | null {
  const dated = expiryLotRows(product).filter((row) => row.expiry && !lotIsOutOfStock(row))
  const pool = dated.length > 0 ? dated : expiryLotRows(product).filter((row) => row.expiry)
  if (pool.length === 0) return null
  return pool.reduce((soonest, row) =>
    row.expiry && soonest && row.expiry.getTime() < soonest.getTime() ? row.expiry : soonest
  , pool[0].expiry)
}

function soonestSavedExpiry(batches: ProductBatch[]): string | null {
  const dated = batches.filter((batch) => !batch.noExpiry && isRealExpiry(batch.expiryDate))
  const withStock = dated.filter((batch) => batch.quantity > 0)
  const pool = withStock.length > 0 ? withStock : dated
  if (pool.length === 0) return null
  const soonest = pool.reduce(
    (best, batch) => (batch.expiryDate.getTime() < best.expiryDate.getTime() ? batch : best),
    pool[0]
  )
  return toDateInputValue(soonest.expiryDate) || null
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

type ProductSnap = { id: string; data: () => Record<string, unknown> | undefined }

async function loadProductWithBatches(docSnap: ProductSnap): Promise<Product> {
  const data = (docSnap.data() ?? {}) as Record<string, unknown>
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

async function loadProductsByIds(ids: string[]): Promise<Product[]> {
  const unique = [...new Set(ids.filter(Boolean))]
  const loaded = await mapPool(unique, 8, async (productId) => {
    const snap = await getDoc(doc(db, col("products"), productId))
    if (!snap.exists()) return null
    return loadProductWithBatches(snap)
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

/** Name prefix search. Does not load the full product list. */
async function productsByName(raw: string): Promise<Product[]> {
  const found = new Map<string, ProductSnap>()
  for (const prefix of nameSearchPrefixes(raw)) {
    const snap = await getDocs(
      query(
        collection(db, col("products")),
        where("name", ">=", prefix),
        where("name", "<=", `${prefix}\uf8ff`),
        limit(20)
      )
    )
    for (const item of snap.docs) found.set(item.id, item)
  }
  return mapPool([...found.values()].slice(0, 20), 8, loadProductWithBatches)
}

async function productsByBarcode(code: string): Promise<Product[]> {
  const matches = await findProductsByBarcode(code)
  return loadProductsByIds(matches.map((item) => item.id))
}

export function ExpiryManagementScreen() {
  const accountMode = useAccountModeScope()
  const { names: categoryOptions } = useDropdownRegistryNames("product_categories")
  const { names: tagOptions } = useDropdownRegistryNames("product_tags")
  const [category, setCategory] = useState("")
  const [tag, setTag] = useState("")
  const [search, setSearch] = useState("")
  const [barcode, setBarcode] = useState("")
  const [lookupNote, setLookupNote] = useState("")
  const [windowDays, setWindowDays] = useState<WindowDays | null>(null)
  const [products, setProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [openProductId, setOpenProductId] = useState<string | null>(null)
  const [draftExpiry, setDraftExpiry] = useState<Record<string, string>>({})
  const [savingBatchId, setSavingBatchId] = useState<string | null>(null)

  const today = useMemo(() => startOfDay(new Date()), [])

  useEffect(() => {
    setProducts([])
    setLookupNote("")
    setOpenProductId(null)
  }, [accountMode])

  useEffect(() => {
    const text = search.trim()
    if (text.length < 2) {
      if (!barcode.trim()) {
        setProducts([])
        setLookupNote("")
        setLoading(false)
      }
      return
    }
    let cancelled = false
    const timer = window.setTimeout(() => {
      setLoading(true)
      setError(null)
      const digitsOnly = /^\d{6,}$/.test(text)
      const request = digitsOnly ? productsByBarcode(text) : productsByName(text)
      request
        .then((rows) => {
          if (cancelled) return
          setProducts(rows)
          setLookupNote(rows.length === 0 ? "No product matches this search." : "")
        })
        .catch((err: unknown) => {
          if (cancelled) return
          setProducts([])
          setError(err instanceof Error ? err.message : "Could not load products")
        })
        .finally(() => {
          if (!cancelled) setLoading(false)
        })
    }, 350)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [accountMode, search, barcode])

  const lookupBarcode = async (code: string) => {
    const cleaned = code.trim()
    if (!cleaned) return
    setSearch("")
    setLoading(true)
    setError(null)
    setLookupNote("")
    try {
      const rows = await productsByBarcode(cleaned)
      setProducts(rows)
      setLookupNote(rows.length === 0 ? "No existing product for this barcode." : "")
      if (rows.length === 0) toast.error("No existing product for this barcode")
    } catch (err) {
      setProducts([])
      setError(err instanceof Error ? err.message : "Could not look up that barcode")
    } finally {
      setLoading(false)
    }
  }

  const lotRows = useMemo(() => products.flatMap((product) => expiryLotRows(product)), [products])

  const counts = useMemo(() => {
    const next = { 3: 0, 7: 0, 15: 0, 30: 0 }
    for (const row of lotRows) {
      if (lotIsOutOfStock(row) || !row.expiry) continue
      for (const window of WINDOWS) {
        if (inNextDays(row.expiry, window.days, today)) next[window.days] += 1
      }
    }
    return next
  }, [lotRows, today])

  const searchText = search.trim().toLowerCase()

  const rows = useMemo(() => {
    return products
      .filter((product) => {
        const lots = expiryLotRows(product)
        if (windowDays != null) {
          const matchesWindow = lots.some(
            (row) => !lotIsOutOfStock(row) && row.expiry != null && inNextDays(row.expiry, windowDays, today)
          )
          if (!matchesWindow) return false
        }
        if (category && product.category !== category) return false
        if (tag && product.tag !== tag) return false
        if (!searchText) return true
        const name = product.name.toLowerCase()
        const code = (product.barcode ?? "").toLowerCase()
        return name.includes(searchText) || code.includes(searchText) || name.startsWith(searchText)
      })
      .map((product) => ({ product, expiry: soonestLotExpiry(product) }))
      .sort((a, b) => {
        if (!a.expiry && !b.expiry) return a.product.name.localeCompare(b.product.name)
        if (!a.expiry) return 1
        if (!b.expiry) return -1
        return a.expiry.getTime() - b.expiry.getTime()
      })
  }, [products, windowDays, today, searchText, category, tag])

  const openProduct = products.find((product) => product.id === openProductId) ?? null
  const openLots = useMemo(() => {
    if (!openProduct) return []
    return [...(openProduct.batches ?? [])].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id)
    )
  }, [openProduct])

  const openProductLots = (product: Product) => {
    const next: Record<string, string> = {}
    for (const batch of product.batches ?? []) {
      next[batch.id] =
        batch.noExpiry || !isRealExpiry(batch.expiryDate) ? "" : toDateInputValue(batch.expiryDate)
    }
    setDraftExpiry(next)
    setOpenProductId(product.id)
  }

  const saveLotExpiry = async (product: Product, batch: ProductBatch) => {
    const raw = (draftExpiry[batch.id] ?? "").trim()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
      toast.error("Enter a valid expiry date")
      return
    }
    const nextExpiry = new Date(raw)
    if (Number.isNaN(nextExpiry.getTime())) {
      toast.error("Enter a valid expiry date")
      return
    }
    setSavingBatchId(batch.id)
    try {
      await updateDoc(doc(db, col("products"), product.id, "batches", batch.id), {
        expiryDate: Timestamp.fromDate(nextExpiry),
        noExpiry: false,
      })
      const nextBatches = (product.batches ?? []).map((item) =>
        item.id === batch.id ? { ...item, expiryDate: nextExpiry, noExpiry: false } : item
      )
      const productExpiry = soonestSavedExpiry(nextBatches)
      await updateDoc(doc(db, col("products"), product.id), {
        ...(productExpiry ? { expiry: productExpiry } : {}),
        updatedAt: Timestamp.now(),
      })
      setProducts((prev) =>
        prev.map((item) =>
          item.id === product.id
            ? { ...item, batches: nextBatches, expiry: productExpiry || item.expiry }
            : item
        )
      )
      toast.success("Expiry updated")
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update expiry")
    } finally {
      setSavingBatchId(null)
    }
  }

  return (
    <div className="mx-auto flex max-w-6xl flex-col gap-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">Expiry Management</h1>
        <p className="text-sm text-muted-foreground">
          Scan a barcode or search by name. Only matching products are loaded.
        </p>
      </div>

      <Card>
        <CardContent className="grid gap-3 pt-4 sm:grid-cols-2">
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-sm font-medium">Scan barcode</p>
            <BarcodeScannerInput
              value={barcode}
              onChange={setBarcode}
              enableCamera={false}
              placeholder="Scan barcode with gun"
              onCommit={(code) => void lookupBarcode(code)}
            />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <p className="text-sm font-medium">Search product</p>
            <div className="relative">
              <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
              <Input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by product name"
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
          {products.length > 0
            ? `${products.length} matching product${products.length === 1 ? "" : "s"}`
            : "Scan a barcode or type at least 2 letters of the product name."}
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
            {windowDays == null ? "Matching products" : `Expiring in next ${windowDays} days`}
          </CardTitle>
          <CardDescription>
            {rows.length} product{rows.length === 1 ? "" : "s"}
            {category ? ` · ${category}` : ""}
            {tag ? ` · ${tag}` : ""}
            . Tap a product to open its lots.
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
          ) : rows.length === 0 ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">
              {lookupNote || "Scan a barcode or search by product name to load products."}
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Product</TableHead>
                  <TableHead>Category</TableHead>
                  <TableHead>Tag</TableHead>
                  <TableHead className="text-right">Lots</TableHead>
                  <TableHead className="text-right">Stock</TableHead>
                  <TableHead>Expiry</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map(({ product, expiry }) => {
                  const left = expiry ? daysFromToday(expiry, today) : null
                  const lotCount = product.batches?.length ?? 0
                  return (
                    <TableRow
                      key={product.id}
                      className="cursor-pointer"
                      onClick={() => openProductLots(product)}
                    >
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
                      <TableCell className="text-right tabular-nums">{lotCount}</TableCell>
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

      <Dialog open={openProduct != null} onOpenChange={(open) => { if (!open) setOpenProductId(null) }}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>{openProduct?.name}</DialogTitle>
            <DialogDescription>
              {openProduct?.barcode || "No barcode"}
              {openProduct ? ` · ₹${openProduct.price}` : ""}
              . Har lot ki expiry alag save hoti hai.
            </DialogDescription>
          </DialogHeader>
          {openProduct && openLots.length === 0 ? (
            <p className="text-sm text-muted-foreground">Is product par koi lot nahi hai.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Lot</TableHead>
                  <TableHead className="text-right">Qty</TableHead>
                  <TableHead>Expiry</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {openProduct
                  ? openLots.map((batch) => {
                      const noExpiry = batch.noExpiry === true || !isRealExpiry(batch.expiryDate)
                      const expiry = noExpiry ? null : batch.expiryDate
                      const left = expiry ? daysFromToday(expiry, today) : null
                      const out = openProduct.stock <= 0 || batch.quantity <= 0
                      return (
                        <TableRow key={batch.id}>
                          <TableCell className="font-mono text-xs text-muted-foreground">
                            {lotLabel(batch)}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">
                            {batch.quantity} {openProduct.unit}
                          </TableCell>
                          <TableCell>
                            <Input
                              type="date"
                              value={draftExpiry[batch.id] ?? ""}
                              onChange={(event) =>
                                setDraftExpiry((prev) => ({ ...prev, [batch.id]: event.target.value }))
                              }
                              className="h-9 w-[10.5rem]"
                            />
                          </TableCell>
                          <TableCell>
                            {out ? (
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
                          <TableCell>
                            <Button
                              type="button"
                              size="sm"
                              disabled={savingBatchId === batch.id || !(draftExpiry[batch.id] ?? "").trim()}
                              onClick={() => void saveLotExpiry(openProduct, batch)}
                            >
                              {savingBatchId === batch.id ? "Saving…" : "Save"}
                            </Button>
                          </TableCell>
                        </TableRow>
                      )
                    })
                  : null}
              </TableBody>
            </Table>
          )}
        </DialogContent>
      </Dialog>
    </div>
  )
}
