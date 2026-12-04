"use client"

import { useEffect, useMemo, useState } from "react"
import { Loader2, Pencil, Plus, Search, Trash2 } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { formatInr } from "@/lib/features/loose-items/calculations"
import type { LooseProduct, LooseProductInput } from "@/lib/features/loose-items/models"
import {
  addLooseProduct,
  deleteLooseProduct,
  generateUniqueLooseBarcode,
  subscribeLooseProducts,
  updateLooseProduct,
} from "@/lib/features/loose-items/service"

type FormState = {
  name: string
  barcode: string
  rate: string
}

const emptyForm = (): FormState => ({
  name: "",
  barcode: "",
  rate: "",
})

export function LooseItemsScreen() {
  const [products, setProducts] = useState<LooseProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [query, setQuery] = useState("")
  const [formOpen, setFormOpen] = useState(false)
  const [editing, setEditing] = useState<LooseProduct | null>(null)
  const [form, setForm] = useState<FormState>(emptyForm)
  const [saving, setSaving] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [deletingId, setDeletingId] = useState<string | null>(null)

  useEffect(() => {
    const unsub = subscribeLooseProducts(
      (rows) => {
        setProducts(rows)
        setLoading(false)
        setError(null)
      },
      (err) => {
        setLoading(false)
        setError(err.message)
      }
    )
    return () => unsub()
  }, [])

  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return products
    return products.filter(
      (product) =>
        product.name.toLowerCase().includes(needle) ||
        product.barcode.toLowerCase().includes(needle)
    )
  }, [products, query])

  const openCreate = () => {
    setEditing(null)
    setForm(emptyForm())
    setFormOpen(true)
  }

  const openEdit = (product: LooseProduct) => {
    setEditing(product)
    setForm({
      name: product.name,
      barcode: product.barcode,
      rate: String(product.ratePerKg),
    })
    setFormOpen(true)
  }

  const remove = async (product: LooseProduct) => {
    if (!window.confirm(`Delete ${product.name}?`)) return
    setDeletingId(product.id)
    try {
      await deleteLooseProduct(product.id)
      toast.success(`${product.name} deleted`)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not delete loose item")
    } finally {
      setDeletingId(null)
    }
  }

  const generate = async () => {
    setGenerating(true)
    try {
      const barcode = await generateUniqueLooseBarcode()
      setForm((current) => ({ ...current, barcode }))
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not generate a barcode")
    } finally {
      setGenerating(false)
    }
  }

  const save = async () => {
    const payload: LooseProductInput = {
      name: form.name,
      category: editing?.category || "Other",
      barcode: form.barcode,
      ratePerKg: Number(form.rate),
      gstPercent: editing?.gstPercent ?? 0,
      stockKg: editing?.stockKg ?? 0,
      minStockKg: editing?.minStockKg ?? null,
      status: editing?.status ?? "active",
    }
    setSaving(true)
    try {
      if (editing) {
        await updateLooseProduct(editing.id, payload, editing)
        toast.success(`${payload.name.trim()} updated`)
      } else {
        await addLooseProduct(payload)
        toast.success(`${payload.name.trim()} added`)
      }
      setFormOpen(false)
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not save loose item")
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto flex max-w-4xl flex-col gap-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Loose Items</h1>
          <p className="text-sm text-muted-foreground">
            Name, rate per kg, and barcode. Scan that barcode on Generate Bill to enter the weight.
          </p>
        </div>
        <Button type="button" onClick={openCreate}>
          <Plus className="size-4" />
          Add loose item
        </Button>
      </div>

      <Card>
        <CardContent className="pt-4">
          <div className="relative">
            <Search className="pointer-events-none absolute top-2.5 left-2.5 size-4 text-muted-foreground" />
            <Input
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search name or barcode"
              className="pl-8"
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardContent className="px-0">
          {loading ? (
            <div className="flex items-center gap-2 px-4 py-8 text-sm text-muted-foreground">
              <Loader2 className="size-4 animate-spin" />
              Loading loose items…
            </div>
          ) : error ? (
            <p className="px-4 py-8 text-sm text-destructive">{error}</p>
          ) : filtered.length === 0 ? (
            <p className="px-4 py-8 text-sm text-muted-foreground">No loose items yet.</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Barcode</TableHead>
                  <TableHead>Rate per kg</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((product) => (
                  <TableRow key={product.id}>
                    <TableCell className="font-medium">{product.name}</TableCell>
                    <TableCell className="font-mono text-xs">{product.barcode}</TableCell>
                    <TableCell>{formatInr(product.ratePerKg)}</TableCell>
                    <TableCell className="text-right">
                      <div className="flex justify-end gap-1">
                        <Button type="button" size="sm" variant="ghost" onClick={() => openEdit(product)}>
                          <Pencil className="size-3.5" />
                          Edit
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          className="text-destructive"
                          disabled={deletingId === product.id}
                          onClick={() => void remove(product)}
                        >
                          {deletingId === product.id ? <Loader2 className="size-3.5 animate-spin" /> : <Trash2 className="size-3.5" />}
                          Delete
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>

      <Dialog open={formOpen} onOpenChange={setFormOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit loose item" : "Add loose item"}</DialogTitle>
          </DialogHeader>
          <div className="grid gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="loose-name">Name</Label>
              <Input
                id="loose-name"
                value={form.name}
                onChange={(event) => setForm({ ...form, name: event.target.value })}
                placeholder="Sugar"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="loose-rate">Rate per kg (₹)</Label>
              <Input
                id="loose-rate"
                inputMode="decimal"
                value={form.rate}
                onChange={(event) => setForm({ ...form, rate: event.target.value })}
                placeholder="65"
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="loose-barcode">Barcode</Label>
              <div className="flex gap-2">
                <Input
                  id="loose-barcode"
                  value={form.barcode}
                  onChange={(event) => setForm({ ...form, barcode: event.target.value })}
                  placeholder="Type or generate"
                  className="font-mono"
                />
                <Button type="button" variant="outline" onClick={() => void generate()} disabled={generating}>
                  {generating ? <Loader2 className="size-4 animate-spin" /> : "Generate"}
                </Button>
              </div>
            </div>
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setFormOpen(false)}>
              Cancel
            </Button>
            <Button type="button" onClick={() => void save()} disabled={saving}>
              {saving ? <Loader2 className="size-4 animate-spin" /> : null}
              {editing ? "Save" : "Add"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
