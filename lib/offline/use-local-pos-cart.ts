"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { barcodesLooseMatch, findCachedProductByBarcode, normalizeScannedBarcode, type BarcodeProductRef } from "@/lib/stock"
import { clampDiscountPercent, lineItemAmount, mrpLineSaved, billingLineFromCatalog } from "@/lib/billing/line-discount"
import type { EditableLiveItem } from "@/components/live-billing/live-bill-items-editor"
import type { LiveBillingLineItem } from "@/lib/features/live_billing_admin/services/live_billing_admin_service"
import { idbDelete, idbGet, idbPut, STORE_KV } from "./idb"
import { cachedToBarcodeRef, loadProductCache, lookupProductFromIdb } from "./product-cache"
import { roundKg, roundMoney } from "@/lib/features/loose-items/calculations"
import type { LooseBillingLine } from "@/lib/features/loose-items/models"

function cartKey(sessionId: string) {
  return `offline-cart:${sessionId}`
}

function toLineItems(items: EditableLiveItem[]): LiveBillingLineItem[] {
  return items.map((item) => ({
    barcode: item.barcode,
    name: item.name,
    price: item.price,
    quantity: item.quantity,
    discountPercent: item.discountPercent,
    ...(item.mrp && item.mrp > 0 ? { mrp: item.mrp } : {}),
    ...(item.productId ? { productId: item.productId } : {}),
    ...(item.isLoose
      ? {
          isLoose: true,
          ...(item.looseProductId ? { looseProductId: item.looseProductId } : {}),
          ...(item.looseLineKey ? { looseLineKey: item.looseLineKey } : {}),
          ...(item.weightGrams != null ? { weightGrams: item.weightGrams } : {}),
          ...(item.weightKg != null ? { weightKg: item.weightKg } : {}),
          ...(item.unit ? { unit: item.unit } : { unit: "kg" }),
          ...(item.ratePerKg != null ? { ratePerKg: item.ratePerKg } : {}),
          ...(item.gstPercent != null ? { gstPercent: item.gstPercent } : {}),
          ...(item.amount != null ? { amount: item.amount } : {}),
        }
      : {}),
  }))
}

export function useLocalPosCart(active: boolean, sessionId: string | null) {
  const [items, setItems] = useState<EditableLiveItem[]>([])
  const [loading, setLoading] = useState(true)
  const persistTimer = useRef<number | null>(null)

  useEffect(() => {
    if (!active || !sessionId) {
      setItems([])
      setLoading(false)
      return
    }
    let cancelled = false
    setLoading(true)
    void idbGet<EditableLiveItem[]>(STORE_KV, cartKey(sessionId))
      .then((saved) => {
        if (!cancelled) setItems(Array.isArray(saved) ? saved : [])
      })
      .catch(() => {
        if (!cancelled) setItems([])
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [active, sessionId])

  useEffect(() => {
    if (!active || !sessionId || loading) return
    if (persistTimer.current) window.clearTimeout(persistTimer.current)
    persistTimer.current = window.setTimeout(() => {
      void idbPut(STORE_KV, items, cartKey(sessionId))
    }, 200)
    return () => {
      if (persistTimer.current) window.clearTimeout(persistTimer.current)
    }
  }, [active, items, loading, sessionId])

  const previewProducts = useCallback(async (barcode: string, productCache: BarcodeProductRef[]) => {
    const cleaned = normalizeScannedBarcode(barcode)
    const matches: BarcodeProductRef[] = []
    if (productCache?.length) {
      for (const p of productCache) {
        if (
          barcodesLooseMatch(p.barcode ?? "", cleaned) ||
          barcodesLooseMatch(p.id, cleaned) ||
          (p.barcodeKeys ?? []).some((k) => barcodesLooseMatch(k, cleaned))
        ) {
          matches.push(p)
        }
      }
    }
    if (matches.length === 0) {
      const rows = await loadProductCache().catch(() => [])
      for (const r of rows) {
        if (
          barcodesLooseMatch(r.barcode ?? "", cleaned) ||
          barcodesLooseMatch(r.id, cleaned) ||
          (r.barcodeKeys ?? []).some((k) => barcodesLooseMatch(k, cleaned))
        ) {
          matches.push(cachedToBarcodeRef(r))
        }
      }
    }
    if (matches.length === 0) {
      throw new Error(`Product not found for barcode: ${cleaned || barcode.trim()}`)
    }
    const fullRows = await loadProductCache().catch(() => [])
    const fullMap = new Map(fullRows.map((r) => [r.id, r]))

    return matches.map((product) => {
      const full = fullMap.get(product.id)
      const billed = billingLineFromCatalog({
        price: product.price,
        mrp: product.mrp,
        discountPercent: product.discountPercent,
      })
      return {
        productId: product.id,
        barcode: normalizeScannedBarcode(product.barcode ?? "") || product.id,
        name: product.name,
        price: billed.price,
        quantity: 1,
        discountPercent: billed.discountPercent,
        ...(billed.mrp ? { mrp: billed.mrp } : {}),
        stock: full?.stock ?? 0,
        unit: full?.unit || "pcs",
      }
    })
  }, [])

  const previewProduct = useCallback(async (barcode: string, productCache: BarcodeProductRef[]) => {
    const all = await previewProducts(barcode, productCache)
    return all[0] satisfies LiveBillingLineItem
  }, [previewProducts])

  const commitPending = useCallback(async (input: {
    barcode: string
    name: string
    price: number
    quantity: number
    discountPercent?: number
    mrp?: number
    productId?: string
  }) => {
    const resolvedBarcode = normalizeScannedBarcode(input.barcode) || input.barcode.trim()
    const name = input.name.trim()
    if (!resolvedBarcode) throw new Error("Barcode is required")
    if (!name) throw new Error("Product name is required")
    const addQty = Math.max(1, Math.floor(Number(input.quantity) || 1))
    const price = Math.max(0, Number(input.price))
    const discountPercent = clampDiscountPercent(input.discountPercent ?? 0)
    const mrp = input.mrp && input.mrp > 0 ? input.mrp : undefined
    let nextQty = addQty
    setItems((prev) => {
      const now = Date.now()
      const existing = prev.find((row) =>
        (row.barcode === resolvedBarcode || row.itemDocId === resolvedBarcode) &&
        (input.productId ? row.productId === input.productId : (mrp ? row.mrp === mrp : true))
      )
      if (existing) {
        nextQty = existing.quantity + addQty
        const current = {
          ...existing,
          name,
          price,
          quantity: nextQty,
          discountPercent,
          updatedAtMs: now,
          ...(mrp ? { mrp } : {}),
          ...(input.productId ? { productId: input.productId } : {}),
        }
        return [current, ...prev.filter((row) => row.itemDocId !== existing.itemDocId)]
      }
      const itemDocId = `${resolvedBarcode}_${mrp ? `mrp_${mrp}` : (input.productId || "1")}`.replace(/[.\s/\\]/g, "_")
      const line: EditableLiveItem = {
        itemDocId,
        barcode: resolvedBarcode,
        name,
        price,
        quantity: addQty,
        discountPercent,
        updatedAtMs: now,
        ...(mrp ? { mrp } : {}),
        ...(input.productId ? { productId: input.productId } : {}),
      }
      return [line, ...prev]
    })
    return {
      barcode: resolvedBarcode,
      name,
      price,
      quantity: nextQty,
      discountPercent,
      ...(mrp ? { mrp } : {}),
      ...(input.productId ? { productId: input.productId } : {}),
    } satisfies LiveBillingLineItem
  }, [])

  const scanProduct = useCallback(async (barcode: string, productCache: BarcodeProductRef[]) => {
    const cleaned = normalizeScannedBarcode(barcode)
    let product = findCachedProductByBarcode(productCache, cleaned)
    if (!product) {
      product = await lookupProductFromIdb(cleaned)
    }
    if (!product) {
      throw new Error(`Product not found for barcode: ${cleaned || barcode.trim()}`)
    }
    const resolvedBarcode = normalizeScannedBarcode(product.barcode ?? "") || product.id
    const name = product.name
    const billed = billingLineFromCatalog({
      price: product.price,
      mrp: product.mrp,
      discountPercent: product.discountPercent,
    })
    const price = billed.price
    const mrp = billed.mrp
    const discountPercent = billed.discountPercent

    let nextQty = 1
    setItems((prev) => {
      const now = Date.now()
      const existing = prev.find((row) => row.barcode === resolvedBarcode || row.itemDocId === resolvedBarcode)
      if (existing) {
        nextQty = existing.quantity + 1
        const current = { ...existing, quantity: nextQty, updatedAtMs: now }
        return [current, ...prev.filter((row) => row.itemDocId !== existing.itemDocId)]
      }
      const line: EditableLiveItem = {
        itemDocId: resolvedBarcode.replace(/[/\\]/g, "_"),
        barcode: resolvedBarcode,
        name,
        price,
        quantity: 1,
        discountPercent,
        updatedAtMs: now,
        ...(mrp ? { mrp } : {}),
      }
      return [line, ...prev]
    })
    return {
      barcode: resolvedBarcode,
      name,
      price,
      quantity: nextQty,
      discountPercent,
      ...(mrp ? { mrp } : {}),
    } satisfies LiveBillingLineItem
  }, [])

  const addManual = useCallback(async (input: { name: string; quantity: number; price: number; discountPercent?: number }) => {
    const name = input.name.trim()
    if (!name) throw new Error("Product name is required")
    const quantity = Math.max(1, Math.floor(Number(input.quantity) || 0))
    const price = Math.max(0, Number(input.price))
    const discountPercent = clampDiscountPercent(input.discountPercent ?? 0)
    const barcode = `OTHER-${Date.now().toString(36).toUpperCase()}`
    const line: EditableLiveItem = {
      itemDocId: `manual_${Date.now().toString(36)}`,
      barcode,
      name,
      price,
      quantity,
      discountPercent,
      updatedAtMs: Date.now(),
    }
    setItems((prev) => [line, ...prev])
    return {
      barcode,
      name,
      price,
      quantity,
      discountPercent,
    } satisfies LiveBillingLineItem
  }, [])

  const commitLooseLine = useCallback(async (line: LooseBillingLine) => {
    const itemDocId = `loose_${line.lineKey}`.replace(/[/\\\s]/g, "_")
    const entry: EditableLiveItem = {
      itemDocId,
      barcode: line.barcode,
      name: line.productName,
      price: line.ratePerKg,
      quantity: line.weightKg,
      discountPercent: 0,
      updatedAtMs: Date.now(),
      isLoose: true,
      looseProductId: line.productId,
      looseLineKey: line.lineKey,
      weightGrams: line.weightGrams,
      weightKg: line.weightKg,
      unit: line.unit,
      ratePerKg: line.ratePerKg,
      gstPercent: line.gstPercent,
      amount: line.amount,
    }
    setItems((prev) => [entry, ...prev])
    return {
      barcode: line.barcode,
      name: line.productName,
      price: line.ratePerKg,
      quantity: line.weightKg,
      discountPercent: 0,
      isLoose: true,
      looseProductId: line.productId,
      looseLineKey: line.lineKey,
      weightGrams: line.weightGrams,
      weightKg: line.weightKg,
      unit: line.unit,
      ratePerKg: line.ratePerKg,
      gstPercent: line.gstPercent,
      amount: line.amount,
    } satisfies LiveBillingLineItem
  }, [])

  const removeItem = useCallback(async (itemDocId: string) => {
    setItems((prev) => prev.filter((row) => row.itemDocId !== itemDocId))
  }, [])

  const updateQuantity = useCallback(async (itemDocId: string, quantity: number) => {
    const nextQty = itemDocId.startsWith("loose_")
      ? Math.round(quantity * 1000) / 1000
      : Math.floor(quantity)
    if (nextQty <= 0) {
      setItems((prev) => prev.filter((row) => row.itemDocId !== itemDocId))
      return
    }
    setItems((prev) => prev.map((row) => (row.itemDocId === itemDocId ? { ...row, quantity: nextQty } : row)))
  }, [])

  const updatePrice = useCallback(async (itemDocId: string, price: number) => {
    const nextPrice = Math.max(0, Number(price))
    if (!Number.isFinite(nextPrice)) throw new Error("Invalid price")
    setItems((prev) => prev.map((row) => (row.itemDocId === itemDocId ? { ...row, price: nextPrice } : row)))
  }, [])

  const updateDiscount = useCallback(async (itemDocId: string, discountPercent: number) => {
    const next = clampDiscountPercent(discountPercent)
    setItems((prev) =>
      prev.map((row) => (row.itemDocId === itemDocId ? { ...row, discountPercent: next } : row))
    )
  }, [])

  const clearCart = useCallback(async () => {
    setItems([])
    if (sessionId) await idbDelete(STORE_KV, cartKey(sessionId))
  }, [sessionId])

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

  return {
    items,
    loading,
    totals,
    lineItems: toLineItems(items),
    previewProduct,
    previewProducts,
    commitPending,
    commitLooseLine,
    scanProduct,
    addManual,
    removeItem,
    updateQuantity,
    updatePrice,
    updateDiscount,
    clearCart,
  }
}
