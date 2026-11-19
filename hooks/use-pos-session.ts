"use client"

import { useEffect, useMemo, useState } from "react"
import { collection, doc, onSnapshot } from "firebase/firestore"
import { db } from "@/lib/firebase"
import { col } from "@/lib/account-mode"
import { useAccountModeScope } from "@/components/account-mode-provider"
import { firestoreNumber, liveSessionItemQuantity } from "@/lib/stock"
import { clampDiscountPercent, lineItemAmount, mrpLineSaved } from "@/lib/billing/line-discount"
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
    const qty = items.reduce((sum, i) => sum + i.quantity, 0)
    const total = items.reduce(
      (sum, i) => sum + lineItemAmount(i.quantity, i.price, i.discountPercent),
      0
    )
    const discountSaved = items.reduce(
      (sum, i) => sum + i.quantity * i.price - lineItemAmount(i.quantity, i.price, i.discountPercent),
      0
    )
    const mrpSaved = items.reduce(
      (sum, i) => sum + mrpLineSaved(i.quantity, i.mrp ?? 0, i.price, i.discountPercent),
      0
    )
    return { lines, qty, total, discountSaved, mrpSaved }
  }, [items])

  return { items, loading, sessionStatus, totals }
}
