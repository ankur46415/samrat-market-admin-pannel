"use client"

import { useMemo, useState } from "react"
import Link from "next/link"
import { format } from "date-fns"
import { ArrowLeft, Loader2, PackagePlus, Search, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { useProducts } from "@/hooks/use-firestore"
import { BarcodeScannerInput } from "@/components/inventory/barcode-scanner-input"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Checkbox } from "@/components/ui/checkbox"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Separator } from "@/components/ui/separator"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import {
  addStockInward,
  availableBatchQuantity,
  deleteStockInwardBatch,
  findProductsByBarcode,
  getProductForInward,
  listProductInwardBatches,
  parseExpiryInput,
  parseInwardQuantity,
  parsePurchasePrice,
  stockTotalAfterInward,
  type StockInwardBatch,
  type StockInwardProduct,
} from "@/lib/features/inventory/services/stock_inward_service"
import {
  inventoryTableFrameClassName,
  invTableCellClass,
  invTableCellNumeric,
  invTableHeadClass,
} from "@/lib/inventory-ui"
import { cn } from "@/lib/utils"

const labelClass = "text-sm font-medium text-foreground"
const inputClass = "h-11 rounded-lg border-border/80 shadow-sm"
const fieldGroup = "space-y-2"

type SelectedProduct = StockInwardProduct & { batches: StockInwardBatch[] }

function formatMoney(amount: number): string {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(amount)
}

function formatQty(quantity: number, unit: string): string {
  const rounded = Math.round(quantity * 1000) / 1000
  return `${rounded} ${unit}`
}

function isRealExpiry(date: Date): boolean {
  return !Number.isNaN(date.getTime()) && date.getFullYear() < 9000
}

function inwardErrorMessage(error: unknown, fallback: string): string {
  const message = error instanceof Error ? error.message : fallback
  return message
}

export function StockInwardScreen() {
  const { products, loading: productsLoading } = useProducts()
  const [barcode, setBarcode] = useState("")
  const [nameQuery, setNameQuery] = useState("")
  const [lookingUp, setLookingUp] = useState(false)
  const [barcodeMatches, setBarcodeMatches] = useState<StockInwardProduct[]>([])
  const [barcodeMiss, setBarcodeMiss] = useState("")
  const [selected, setSelected] = useState<SelectedProduct | null>(null)
  const [quantity, setQuantity] = useState("")
  const [purchasePrice, setPurchasePrice] = useState("")
  const [expiry, setExpiry] = useState("")
  const [noExpiry, setNoExpiry] = useState(false)
  const [saving, setSaving] = useState(false)
  const [batchToDelete, setBatchToDelete] = useState<StockInwardBatch | null>(null)
  const [deleting, setDeleting] = useState(false)

  const nameMatches = useMemo(() => {
    const q = nameQuery.trim().toLowerCase()
    if (q.length < 2) return []
    return products
      .filter((product) => product.name.toLowerCase().includes(q))
      .slice(0, 8)
  }, [nameQuery, products])

  const batchAvailable = selected ? availableBatchQuantity(selected.batches) : 0
  const currentStock = selected ? Math.max(selected.stock, batchAvailable) : 0

  let enteredQty = 0
  try {
    enteredQty = quantity.trim() ? parseInwardQuantity(quantity) : 0
  } catch {
    enteredQty = 0
  }
  const stockPreview = selected ? stockTotalAfterInward(selected.stock, batchAvailable, enteredQty) : 0

  const openProduct = async (productId: string) => {
    setLookingUp(true)
    try {
      const [product, batches] = await Promise.all([
        getProductForInward(productId),
        listProductInwardBatches(productId),
      ])
      if (!product) {
        toast.error("Product not found. Stock inward only updates an existing product.")
        return
      }
      setSelected({ ...product, batches })
      setBarcodeMatches([])
      setBarcodeMiss("")
      setQuantity("")
      setPurchasePrice("")
      setExpiry("")
      setNoExpiry(false)
    } catch (error) {
      console.error("Stock inward product load failed:", error)
      toast.error(error instanceof Error ? error.message : "Could not open that product")
    } finally {
      setLookingUp(false)
    }
  }

  const lookupBarcode = async (code: string) => {
    const cleaned = code.trim()
    if (!cleaned) return
    setLookingUp(true)
    setBarcodeMiss("")
    setBarcodeMatches([])
    try {
      const matches = await findProductsByBarcode(cleaned)
      if (matches.length === 0) {
        setBarcodeMiss(cleaned)
        toast.error("No existing product for this barcode")
        return
      }
      if (matches.length === 1) {
        await openProduct(matches[0].id)
        return
      }
      setBarcodeMatches(matches)
    } catch (error) {
      console.error("Stock inward barcode lookup failed:", error)
      toast.error(inwardErrorMessage(error, "Could not look up that barcode"))
    } finally {
      setLookingUp(false)
    }
  }

  const handleSave = async (event: React.FormEvent) => {
    event.preventDefault()
    if (!selected || saving) return

    let parsedQty: number
    let parsedPrice: number
    let expiryDate: Date | null = null
    try {
      parsedQty = parseInwardQuantity(quantity)
      parsedPrice = parsePurchasePrice(purchasePrice)
      if (noExpiry && expiry.trim()) throw new Error("Clear the expiry date or uncheck No expiry")
      if (!noExpiry) expiryDate = parseExpiryInput(expiry)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Check the stock entry")
      return
    }

    setSaving(true)
    try {
      const result = await addStockInward({
        productId: selected.id,
        quantity: parsedQty,
        purchasePrice: parsedPrice,
        expiryDate,
        noExpiry,
        currentStock: selected.stock,
      })
      const nextStock = stockTotalAfterInward(selected.stock, 0, parsedQty)
      const newBatch: StockInwardBatch = {
        id: result.batchId,
        quantity: result.quantity,
        receivedQuantity: result.quantity,
        purchasePrice: result.purchasePrice,
        expiryDate: result.expiryDate,
        createdAt: new Date(),
        noExpiry: result.noExpiry,
        source: "stock-inward",
      }
      setSelected({
        ...selected,
        stock: nextStock,
        batches: [newBatch, ...selected.batches],
      })
      setQuantity("")
      setPurchasePrice("")
      setExpiry("")
      setNoExpiry(false)
      toast.success(`Stock updated to ${formatQty(nextStock, selected.unit)}`)
    } catch (error) {
      console.error("Stock inward save failed:", error)
      toast.error(inwardErrorMessage(error, "Could not save stock inward"))
    } finally {
      setSaving(false)
    }
  }

  const handleDelete = async () => {
    if (!selected || !batchToDelete || deleting) return
    const removed = batchToDelete
    setDeleting(true)
    try {
      const removeQty = removed.quantity > 0 ? removed.quantity : 0
      await deleteStockInwardBatch(selected.id, removed.id, removeQty, selected.stock)
      const nextStock = stockTotalAfterInward(selected.stock, 0, 0) - removeQty
      setSelected({
        ...selected,
        stock: nextStock > 0 ? Math.round(nextStock * 1000) / 1000 : 0,
        batches: selected.batches.filter((batch) => batch.id !== removed.id),
      })
      toast.success("Batch deleted")
      setBatchToDelete(null)
    } catch (error) {
      console.error("Stock inward batch delete failed:", error)
      toast.error(inwardErrorMessage(error, "Could not delete that batch"))
    } finally {
      setDeleting(false)
    }
  }

  return (
    <div className="w-full space-y-8 pb-12">
      <div className="flex items-start gap-4">
        <Button variant="ghost" size="icon" className="mt-0.5 shrink-0 rounded-lg" asChild>
          <Link href="/inventory">
            <ArrowLeft className="h-4 w-4" />
          </Link>
        </Button>
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold uppercase tracking-wide text-primary">Inventory</p>
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">Stock Inward</h1>
          <p className="text-sm text-muted-foreground">
            Existing product par naya batch add karein. Barcode, name aur selling price same rehte hain.
          </p>
        </div>
      </div>

      <Card className="overflow-hidden border-border/80 shadow-lg shadow-black/[0.04]">
        <CardHeader className="space-y-2 border-b border-border/60 bg-muted/25 pb-5">
          <CardTitle className="flex items-center gap-2 text-xl">
            <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Search className="h-5 w-5" />
            </span>
            Find product
          </CardTitle>
          <CardDescription>
            Barcode scan ya product name se dhundhein. Naya product yahan create nahi hota.
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-6 px-4 py-6 sm:px-6">
          <div className={fieldGroup}>
            <Label htmlFor="inward-barcode" className={labelClass}>
              Barcode
            </Label>
            <BarcodeScannerInput
              id="inward-barcode"
              value={barcode}
              onChange={setBarcode}
              onCommit={(code) => void lookupBarcode(code)}
              placeholder="Scan or type barcode…"
              className={inputClass}
              disabled={lookingUp}
              enableCamera={false}
            />
            <div className="flex justify-end">
              <Button
                type="button"
                variant="outline"
                className="rounded-lg"
                disabled={lookingUp || !barcode.trim()}
                onClick={() => void lookupBarcode(barcode)}
              >
                {lookingUp ? <Loader2 className="h-4 w-4 animate-spin" /> : "Find"}
              </Button>
            </div>
          </div>

          {barcodeMiss ? (
            <p className="text-sm text-destructive">
              Barcode {barcodeMiss} inventory mein nahi hai. Pehle Add product & batch se product banayein.
            </p>
          ) : null}

          {barcodeMatches.length > 1 ? (
            <div className="space-y-2">
              <p className="text-sm text-muted-foreground">
                Is barcode par kai products hain. Jis par stock add karna hai use choose karein.
              </p>
              <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/80">
                {barcodeMatches.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/40"
                    onClick={() => void openProduct(product.id)}
                  >
                    <span>
                      <span className="block font-medium">{product.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {product.barcode || "No barcode"}
                        {product.mrp != null ? ` · MRP ${formatMoney(product.mrp)}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      {formatQty(product.stock, product.unit)}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}

          <Separator />

          <div className={fieldGroup}>
            <Label htmlFor="inward-name" className={labelClass}>
              Product name
            </Label>
            <Input
              id="inward-name"
              value={nameQuery}
              onChange={(event) => setNameQuery(event.target.value)}
              placeholder="Type at least 2 letters…"
              className={inputClass}
              autoComplete="off"
            />
            {productsLoading && nameQuery.trim().length >= 2 ? (
              <p className="text-sm text-muted-foreground">Loading products…</p>
            ) : null}
            {nameQuery.trim().length >= 2 && !productsLoading && nameMatches.length === 0 ? (
              <p className="text-sm text-muted-foreground">No existing product with this name.</p>
            ) : null}
            {nameMatches.length > 0 ? (
              <div className="divide-y divide-border/70 overflow-hidden rounded-lg border border-border/80">
                {nameMatches.map((product) => (
                  <button
                    key={product.id}
                    type="button"
                    className="flex w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-muted/40"
                    onClick={() => void openProduct(product.id)}
                  >
                    <span>
                      <span className="block font-medium">{product.name}</span>
                      <span className="text-xs text-muted-foreground">
                        {product.barcode || "No barcode"}
                        {product.category ? ` · ${product.category}` : ""}
                      </span>
                    </span>
                    <span className="shrink-0 text-sm tabular-nums text-muted-foreground">
                      {formatQty(product.stock, product.unit)}
                    </span>
                  </button>
                ))}
              </div>
            ) : null}
          </div>
        </CardContent>
      </Card>

      {selected ? (
        <form onSubmit={(event) => void handleSave(event)}>
          <Card className="overflow-hidden border-border/80 shadow-lg shadow-black/[0.04]">
            <CardHeader className="space-y-2 border-b border-border/60 bg-muted/25 pb-5">
              <CardTitle className="flex items-center gap-2 text-xl">
                <span className="flex h-9 w-9 items-center justify-center rounded-lg bg-primary/10 text-primary">
                  <PackagePlus className="h-5 w-5" />
                </span>
                New batch
              </CardTitle>
              <CardDescription>
                Purane batch ki expiry aur quantity overwrite nahi hoti. Sale pehle sabse pehle expire hone wale batch se quantity kaategi.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-6 px-4 py-6 sm:px-6">
              <div className="grid gap-3 rounded-lg border border-border/70 bg-muted/20 p-4 sm:grid-cols-2 lg:grid-cols-4">
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Product</p>
                  <p className="font-medium">{selected.name}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Barcode</p>
                  <p className="font-mono text-sm">{selected.barcode || "—"}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Selling price</p>
                  <p className="tabular-nums">{formatMoney(selected.price)}</p>
                </div>
                <div>
                  <p className="text-xs font-medium uppercase tracking-wide text-muted-foreground">Current stock</p>
                  <p className="tabular-nums font-medium">{formatQty(currentStock, selected.unit)}</p>
                </div>
              </div>

              <div className="grid max-w-3xl gap-6 sm:grid-cols-2">
                <div className={fieldGroup}>
                  <Label htmlFor="inward-qty" className={labelClass}>
                    New stock quantity <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="inward-qty"
                    type="number"
                    min="0"
                    step="any"
                    placeholder="0"
                    value={quantity}
                    onChange={(event) => setQuantity(event.target.value)}
                    className={cn(inputClass, "tabular-nums")}
                    required
                  />
                </div>
                <div className={fieldGroup}>
                  <Label htmlFor="inward-cost" className={labelClass}>
                    Purchase price (INR) <span className="text-destructive">*</span>
                  </Label>
                  <Input
                    id="inward-cost"
                    type="number"
                    min="0"
                    step="0.01"
                    placeholder="0.00"
                    value={purchasePrice}
                    onChange={(event) => setPurchasePrice(event.target.value)}
                    className={cn(inputClass, "tabular-nums")}
                    required
                  />
                </div>
                <div className={cn(fieldGroup, "sm:col-span-2")}>
                  <div className="flex items-center gap-3 rounded-lg border border-border/70 bg-muted/20 px-4 py-3">
                    <Checkbox
                      id="inward-no-expiry"
                      checked={noExpiry}
                      onCheckedChange={(checked) => {
                        const next = checked === true
                        setNoExpiry(next)
                        if (next) setExpiry("")
                      }}
                    />
                    <Label htmlFor="inward-no-expiry" className="cursor-pointer text-sm font-medium leading-snug">
                      No expiry — is batch par expiry date nahi hai
                    </Label>
                  </div>
                </div>
                <div className={fieldGroup}>
                  <Label htmlFor="inward-expiry" className={labelClass}>
                    New expiry date{" "}
                    <span className="font-normal text-muted-foreground">
                      {noExpiry ? "(disabled)" : ""}
                    </span>
                    {noExpiry ? null : <span className="text-destructive"> *</span>}
                  </Label>
                  <Input
                    id="inward-expiry"
                    type="date"
                    value={expiry}
                    disabled={noExpiry}
                    onChange={(event) => {
                      setExpiry(event.target.value)
                      setNoExpiry(false)
                    }}
                    className={inputClass}
                    required={!noExpiry}
                  />
                </div>
              </div>

              {enteredQty > 0 ? (
                <p className="text-sm text-muted-foreground tabular-nums">
                  Save ke baad stock {formatQty(stockPreview, selected.unit)} ho jayega.
                </p>
              ) : null}

              <div className="flex flex-col-reverse gap-3 sm:flex-row sm:items-center sm:justify-between">
                <Button
                  type="button"
                  variant="ghost"
                  className="rounded-lg text-muted-foreground"
                  onClick={() => setSelected(null)}
                >
                  Clear product
                </Button>
                <Button type="submit" disabled={saving} size="lg" className="rounded-lg px-8 shadow-sm">
                  {saving ? "Saving…" : "Save stock"}
                </Button>
              </div>

              <Separator />

              <div className="space-y-3">
                <div>
                  <h2 className="text-base font-semibold">Stock inward history</h2>
                  <p className="text-sm text-muted-foreground">
                    Har row ek alag batch hai. Available quantity sale ke baad kam hoti hai. Entry date aur purchase price same rehte hain.
                    Opening row tabhi banti hai jab product par stock tha lekin koi batch nahi — purane batches change nahi hote.
                  </p>
                </div>
                {selected.batches.length === 0 ? (
                  <p className="text-sm text-muted-foreground">Is product par abhi koi batch nahi hai.</p>
                ) : (
                  <div className={inventoryTableFrameClassName("overflow-x-auto")}>
                    <Table>
                      <TableHeader>
                        <TableRow className="border-b-0 hover:bg-transparent">
                          <TableHead className={invTableHeadClass}>Entry date</TableHead>
                          <TableHead className={cn(invTableHeadClass, "text-right")}>Inward qty</TableHead>
                          <TableHead className={cn(invTableHeadClass, "text-right")}>Available</TableHead>
                          <TableHead className={cn(invTableHeadClass, "text-right")}>Purchase price</TableHead>
                          <TableHead className={invTableHeadClass}>Expiry</TableHead>
                          <TableHead className={invTableHeadClass}>Entry</TableHead>
                          <TableHead className={cn(invTableHeadClass, "w-16 text-right")}> </TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {selected.batches.map((batch) => (
                          <TableRow key={batch.id}>
                            <TableCell className={invTableCellClass}>
                              {format(batch.createdAt, "dd MMM yyyy, hh:mm a")}
                            </TableCell>
                            <TableCell className={invTableCellNumeric}>
                              {batch.receivedQuantity != null
                                ? formatQty(batch.receivedQuantity, selected.unit)
                                : "—"}
                            </TableCell>
                            <TableCell className={invTableCellNumeric}>
                              {formatQty(batch.quantity, selected.unit)}
                            </TableCell>
                            <TableCell className={invTableCellNumeric}>
                              {batch.purchasePrice != null ? formatMoney(batch.purchasePrice) : "—"}
                            </TableCell>
                            <TableCell className={invTableCellClass}>
                              {batch.noExpiry || !isRealExpiry(batch.expiryDate)
                                ? "No expiry"
                                : format(batch.expiryDate, "dd MMM yyyy")}
                            </TableCell>
                            <TableCell className={invTableCellClass}>
                              {batch.source === "stock-inward" ? (
                                <Badge variant="outline">Inward</Badge>
                              ) : batch.source === "opening-stock" ? (
                                <Badge variant="outline">Opening</Badge>
                              ) : (
                                <span className="text-muted-foreground">Existing</span>
                              )}
                            </TableCell>
                            <TableCell className={cn(invTableCellClass, "text-right")}>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="h-8 w-8 text-destructive hover:text-destructive"
                                disabled={deleting || saving}
                                aria-label="Delete batch"
                                onClick={() => setBatchToDelete(batch)}
                              >
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                )}
              </div>
            </CardContent>
          </Card>
        </form>
      ) : null}

      <AlertDialog open={batchToDelete != null} onOpenChange={(open) => !open && !deleting && setBatchToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this batch?</AlertDialogTitle>
            <AlertDialogDescription>
              {batchToDelete
                ? `Available ${formatQty(batchToDelete.quantity, selected?.unit ?? "pcs")} is stock se hat jayegi. Doosri batches same rahengi.`
                : "This batch will be removed."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={deleting}>Cancel</AlertDialogCancel>
            <AlertDialogAction
              disabled={deleting}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(event) => {
                event.preventDefault()
                void handleDelete()
              }}
            >
              {deleting ? "Deleting…" : "Delete"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  )
}
