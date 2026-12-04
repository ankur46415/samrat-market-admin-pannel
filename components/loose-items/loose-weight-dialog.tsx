"use client"

import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  formatInr,
  formatSyncedGrams,
  formatSyncedKg,
  looseAmount,
  looseLineFromWeight,
  parseDraftDecimal,
  parsePositiveDecimal,
} from "@/lib/features/loose-items/calculations"
import type { LooseBillingLine, LooseProduct } from "@/lib/features/loose-items/models"

const QUICK_WEIGHTS = [
  { label: "50g", grams: 50 },
  { label: "100g", grams: 100 },
  { label: "250g", grams: 250 },
  { label: "500g", grams: 500 },
  { label: "750g", grams: 750 },
  { label: "1 KG", grams: 1000 },
] as const

export function LooseWeightEntryDialog({
  product,
  open,
  onOpenChange,
  onAdd,
}: {
  product: LooseProduct | null
  open: boolean
  onOpenChange: (open: boolean) => void
  onAdd: (line: LooseBillingLine) => void | Promise<void>
}) {
  const [gramsText, setGramsText] = useState("")
  const [kgText, setKgText] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    if (!open) return
    setGramsText("")
    setKgText("")
    setError(null)
    setSaving(false)
    const timer = window.setTimeout(() => {
      document.getElementById("loose-weight-grams")?.focus()
    }, 30)
    return () => window.clearTimeout(timer)
  }, [open, product?.id])

  const grams = parsePositiveDecimal(gramsText)
  const amount = product && grams ? looseAmount(product.ratePerKg, grams) : 0

  const applyGrams = (raw: string) => {
    setGramsText(raw)
    setError(null)
    if (raw.trim() === "") {
      setKgText("")
      return
    }
    const next = parseDraftDecimal(raw)
    if (next == null) return
    setKgText(formatSyncedKg(next))
  }

  const applyKg = (raw: string) => {
    setKgText(raw)
    setError(null)
    if (raw.trim() === "") {
      setGramsText("")
      return
    }
    const next = parseDraftDecimal(raw)
    if (next == null) return
    setGramsText(formatSyncedGrams(next))
  }

  const applyQuick = (quickGrams: number) => {
    setError(null)
    setGramsText(String(quickGrams))
    setKgText(formatSyncedKg(quickGrams))
    document.getElementById("loose-weight-grams")?.focus()
  }

  const cancel = () => {
    setGramsText("")
    setKgText("")
    setError(null)
    onOpenChange(false)
  }

  const add = async () => {
    if (!product || saving) return
    if (!grams) {
      setError("Enter a weight greater than zero")
      return
    }
    setSaving(true)
    try {
      await onAdd(looseLineFromWeight(product, grams))
      onOpenChange(false)
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not add this weight")
      setSaving(false)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : cancel())}>
      <DialogContent
        className="sm:max-w-md"
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            add()
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{product?.name ?? "Loose item"}</DialogTitle>
          <DialogDescription>
            Barcode {product?.barcode ?? "—"} · Rate {product ? formatInr(product.ratePerKg) : "—"} / kg
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="loose-weight-grams">Weight (grams)</Label>
              <Input
                id="loose-weight-grams"
                inputMode="decimal"
                autoComplete="off"
                value={gramsText}
                placeholder="500"
                onChange={(event) => applyGrams(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="loose-weight-kg">Weight (kg)</Label>
              <Input
                id="loose-weight-kg"
                inputMode="decimal"
                autoComplete="off"
                value={kgText}
                placeholder="0.500"
                onChange={(event) => applyKg(event.target.value)}
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            {QUICK_WEIGHTS.map((item) => (
              <Button
                key={item.label}
                type="button"
                variant="outline"
                className="h-9"
                onClick={() => applyQuick(item.grams)}
              >
                {item.label}
              </Button>
            ))}
          </div>
          <div className="rounded-lg border bg-muted/40 px-3 py-3">
            <p className="text-xs text-muted-foreground">Amount</p>
            <p className="text-2xl font-semibold tabular-nums">{formatInr(amount)}</p>
            <p className="text-xs text-muted-foreground">
              (grams ÷ 1000) × rate per kg
              {product ? ` · GST ${product.gstPercent}% recorded, not added` : ""}
            </p>
          </div>
          {error ? <p className="text-sm text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="outline" onClick={cancel}>
            Cancel
          </Button>
          <Button type="button" onClick={() => void add()} disabled={!grams || saving}>
            Add to billing
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
