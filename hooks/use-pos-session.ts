"use client"

import { useEffect, useMemo, useState } from "react"
import { collection, doc, onSnapshot } from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { useAccountModeScope } from "@/components/account-mode-provider"
import { firestoreNumber, liveSessionItemQuantity } from "@/lib/stock"
import { clampDiscountPercent, lineItemAmount, mrpLineSaved } from "@/lib/billing/line-discount"
import { roundKg, roundMoney } from "@/lib/features/loose-items/calculations"
import type { EditableLiveItem } from "@/components/live-billing/live-bill-items-editor"

export function usePosSession(sessionId: string | null) {
  const accountMode = useAccountModeScope()
  const [items, setItems] = useState<EditableLiveItem[]>([])
  const [loading, setLoading] = useState(true)
  const [sessionStatus, setSessionStatus] = useState<string>("active")

  useEffect(() => {
    if (!sessionId) {
      setItems([])
      setLoading(false)
      return
    }

    setLoading(true)

    const sessionRef = doc(db, col("live_sessions"), sessionId)
    const unsubSession = onSnapshot(
      sessionRef,
      (snap) => {
        if (!snap.exists()) {
          setSessionStatus("unknown")
          return
        }
        const data = snap.data() as Record<string, unknown>
        setSessionStatus(String(data.status ?? "active"))
      },
      () => setSessionStatus("unknown")
    )

    const itemsCol = collection(db, col("live_sessions"), sessionId, "items")
    const unsubItems = onSnapshot(
      itemsCol,
      (snapshot) => {
        const next = snapshot.docs
          .map((d) => {
            const data = d.data() as Record<string, unknown>
            const mrpRaw = firestoreNumber(data.mrp, 0)
            const stamped = data.updatedAt as { toMillis?: () => number } | undefined
            const updatedAtMs = stamped?.toMillis?.() ?? d.updateTime?.toMillis?.() ?? 0
            const productId = typeof data.productId === "string" && data.productId.trim() ? data.productId.trim() : undefined
            const isLoose = data.isLoose === true
            const looseProductId =
              typeof data.looseProductId === "string" && data.looseProductId.trim()
                ? data.looseProductId.trim()
                : undefined
            const looseLineKey =
              typeof data.looseLineKey === "string" && data.looseLineKey.trim()
                ? data.looseLineKey.trim()
                : undefined
            const weightGrams = firestoreNumber(data.weightGrams, 0)
            const weightKg = firestoreNumber(data.weightKg, 0)
            const ratePerKg = firestoreNumber(data.ratePerKg, 0)
            const gstPercent = firestoreNumber(data.gstPercent, NaN)
            const amount = firestoreNumber(data.amount, NaN)
            const unit = typeof data.unit === "string" && data.unit.trim() ? data.unit.trim() : undefined
            return {
              itemDocId: d.id,
              barcode: String(data.barcode ?? d.id),
              name: String(data.name ?? "").trim(),
              price: firestoreNumber(data.price, 0),
              quantity: liveSessionItemQuantity(data),
              discountPercent: clampDiscountPercent(firestoreNumber(data.discountPercent, 0)),
              updatedAtMs,
              ...(mrpRaw > 0 ? { mrp: mrpRaw } : {}),
              ...(productId ? { productId } : {}),
              ...(isLoose
                ? {
                    isLoose: true,
                    ...(looseProductId ? { looseProductId } : {}),
                    ...(looseLineKey ? { looseLineKey } : {}),
                    ...(weightGrams > 0 ? { weightGrams } : {}),
                    ...(weightKg > 0 ? { weightKg } : {}),
                    ...(ratePerKg > 0 ? { ratePerKg } : {}),
                    ...(Number.isFinite(gstPercent) ? { gstPercent } : {}),
                    ...(Number.isFinite(amount) ? { amount } : {}),
                    ...(unit ? { unit } : { unit: "kg" }),
                  }
                : {}),
            } satisfies EditableLiveItem
          })
          .sort((a, b) => (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0) || a.name.localeCompare(b.name))
        setItems(next)
        setLoading(false)
      },
      () => {
        setItems([])
        setLoading(false)
      }
    )

    return () => {
      unsubSession()
      unsubItems()
    }
  }, [accountMode, sessionId])

  const totals = useMemo(() => {
    const lines = items.length
    const qty = roundKg(items.reduce((sum, i) => sum + i.quantity, 0))
    const itemTotal = (i: EditableLiveItem) => {
      if (i.isLoose) {
        const base =
          i.amount != null && i.price === i.ratePerKg && i.quantity === i.weightKg
            ? i.amount
            : roundMoney(i.quantity * i.price)
        return roundMoney(base * (1 - clampDiscountPercent(i.discountPercent) / 100))
      }
      return lineItemAmount(i.quantity, i.price, i.discountPercent)
    }
    const itemBase = (i: EditableLiveItem) =>
      i.isLoose
        ? i.amount != null && i.price === i.ratePerKg && i.quantity === i.weightKg
          ? i.amount
          : roundMoney(i.quantity * i.price)
        : i.quantity * i.price
    const total = roundMoney(items.reduce((sum, i) => sum + itemTotal(i), 0))
    const discountSaved = roundMoney(
      items.reduce((sum, i) => sum + (itemBase(i) - itemTotal(i)), 0)
    )
    const mrpSaved = items.reduce(
      (sum, i) => sum + mrpLineSaved(i.quantity, i.mrp ?? 0, i.price, i.discountPercent),
      0
    )
    return { lines, qty, total, discountSaved, mrpSaved }
  }, [items])

  return { items, loading, sessionStatus, totals }
}
