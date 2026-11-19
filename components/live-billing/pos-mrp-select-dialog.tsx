"use client"

import { useEffect, useRef } from "react"
import { Check, Layers } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import type { PosScanResult } from "@/hooks/use-pos-scanner"

function formatCurrency(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 0,
  }).format(amount)
}

export function PosMrpSelectDialog({
  open,
  barcode,
  candidates,
  onSelect,
  onDismiss,
}: {
  open: boolean
  barcode: string | null
  candidates: PosScanResult[]
  onSelect: (candidate: PosScanResult) => void
  onDismiss: () => void
}) {
  const firstButtonRef = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    if (open) {
      const timer = window.setTimeout(() => {
        firstButtonRef.current?.focus()
      }, 50)
      return () => window.clearTimeout(timer)
    }
  }, [open])

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onDismiss()
      }}
    >
      <DialogContent
        className="sm:max-w-md border-border/80"
        onEscapeKeyDown={onDismiss}
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-lg">
            <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Layers className="h-4 w-4" />
            </span>
            Select Product MRP
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Multiple products found for barcode <strong className="font-mono text-foreground">{barcode}</strong>.
            Check the physical product packet and select the matching MRP:
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[360px] space-y-2 overflow-y-auto py-1">
          {candidates.map((candidate, idx) => {
            const mrpDisplay =
              candidate.mrp != null && candidate.mrp > 0
                ? formatCurrency(candidate.mrp)
                : "No MRP"
            const priceDisplay = formatCurrency(candidate.price)
            const stockDisplay = candidate.stock != null ? String(candidate.stock) : "0"

            return (
              <div
                key={candidate.productId || `${candidate.barcode}_${candidate.mrp}_${idx}`}
                onClick={() => onSelect(candidate)}
                className="group flex items-center justify-between gap-3 rounded-lg border border-border/80 p-3 transition-colors hover:border-primary/60 hover:bg-muted/40 cursor-pointer"
              >
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-sm text-foreground truncate">
                    {candidate.name}
                  </p>
                  <div className="mt-1 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
                    <span>
                      MRP: <strong className="text-foreground">{mrpDisplay}</strong>
                    </span>
                    <span>
                      Selling Price: <strong className="text-foreground">{priceDisplay}</strong>
                    </span>
                    <span>
                      Stock: <strong className="text-foreground">{stockDisplay}</strong>
                    </span>
                  </div>
                </div>

                <Button
                  ref={idx === 0 ? firstButtonRef : undefined}
                  size="sm"
                  className="font-semibold"
                  onClick={(e) => {
                    e.stopPropagation()
                    onSelect(candidate)
                  }}
                >
                  <Check className="mr-1 h-3.5 w-3.5" />
                  Select
                </Button>
              </div>
            )
          })}
        </div>

        <DialogFooter className="border-t border-border/60 pt-3">
          <Button variant="outline" onClick={onDismiss} className="w-full sm:w-auto">
            Cancel
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

