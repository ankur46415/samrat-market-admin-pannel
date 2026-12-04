"use client"

import { useCallback, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import { normalizeScannedBarcode, type BarcodeProductRef } from "@/lib/stock"
import { lookupProductForBilling, lookupProductsForBilling } from "@/lib/features/live_billing_admin/services/live_billing_admin_service"
import { DRAFT_BILLING_BLOCKED_MESSAGE } from "@/lib/features/inventory/services/draft_product_service"
import { playScanFound, playScanNotFound } from "@/lib/pos-scan-sounds"
import type { LooseProduct } from "@/lib/features/loose-items/models"
import { findLooseProductByBarcode } from "@/lib/features/loose-items/service"

export type PosScanResult = {
  name: string
  barcode: string
  quantity: number
  price: number
  discountPercent: number
  mrp?: number
  productId?: string
  stock?: number
}

export function usePosScanner({
  sessionId,
  productCache,
  enabled = true,
  locked = false,
  lookupItem,
  lookupMultipleItems,
}: {
  sessionId: string | null
  /** Optional in-memory cache; billing scans use direct Firestore barcode queries when omitted. */
  productCache?: BarcodeProductRef[]
  enabled?: boolean
  /** True while a found item is waiting for Add / Remove. */
  locked?: boolean
  lookupItem?: (barcode: string, productCache: BarcodeProductRef[]) => Promise<PosScanResult | null>
  lookupMultipleItems?: (barcode: string, productCache: BarcodeProductRef[]) => Promise<PosScanResult[]>
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const queueRef = useRef<string[]>([])
  const processingRef = useRef(false)
  const productCacheRef = useRef(productCache ?? [])
  const sessionIdRef = useRef(sessionId)
  const enabledRef = useRef(enabled)
  const lockedRef = useRef(locked)
  const holdFocusRef = useRef(false)

  productCacheRef.current = productCache ?? []
  sessionIdRef.current = sessionId
  enabledRef.current = enabled

  const [isProcessing, setIsProcessing] = useState(false)
  const [statusMessage, setStatusMessage] = useState("Ready to scan")
  const [statusTone, setStatusTone] = useState<"idle" | "success" | "error" | "processing">("idle")
  const [lastScan, setLastScan] = useState<PosScanResult | null>(null)
  const [lastFailedBarcode, setLastFailedBarcode] = useState<string | null>(null)
  const [notFoundBarcode, setNotFoundBarcode] = useState<string | null>(null)
  const [notFoundKey, setNotFoundKey] = useState(0)
  const [flashKey, setFlashKey] = useState(0)
  const [scanFieldValue, setScanFieldValue] = useState("")
  const [multipleMatches, setMultipleMatches] = useState<{
    barcode: string
    candidates: PosScanResult[]
  } | null>(null)
  const [looseMatch, setLooseMatch] = useState<LooseProduct | null>(null)

  lockedRef.current = locked || Boolean(multipleMatches) || Boolean(looseMatch)

  const clearScanInput = useCallback(() => {
    setScanFieldValue("")
    if (inputRef.current) inputRef.current.value = ""
  }, [])

  const clearMultipleMatches = useCallback(() => {
    setMultipleMatches(null)
    lockedRef.current = false
    setStatusTone("idle")
    setStatusMessage("Ready to scan")
  }, [])

  const clearLooseMatch = useCallback(() => {
    setLooseMatch(null)
    lockedRef.current = false
    setStatusTone("idle")
    setStatusMessage("Ready to scan")
  }, [])

  const selectMrpCandidate = useCallback(
    (item: PosScanResult) => {
      setMultipleMatches(null)
      const result: PosScanResult = {
        name: item.name,
        barcode: item.barcode,
        quantity: item.quantity || 1,
        price: item.price,
        discountPercent: item.discountPercent ?? 0,
        ...(item.mrp && item.mrp > 0 ? { mrp: item.mrp } : {}),
        productId: item.productId,
        stock: item.stock,
      }
      setLastScan(result)
      setLastFailedBarcode(null)
      setNotFoundBarcode(null)
      setFlashKey((k) => k + 1)
      setStatusTone("success")
      setStatusMessage(`Press Enter to add ${item.name} — scan locked`)
      playScanFound()
      lockedRef.current = true
      clearScanInput()
    },
    [clearScanInput]
  )

  const showScanInField = useCallback((raw: string) => {
    const barcode = normalizeScannedBarcode(raw) || raw.trim()
    if (!barcode) return
    setScanFieldValue(barcode)
    if (inputRef.current) inputRef.current.value = barcode
  }, [])

  const holdFocus = useCallback(() => {
    holdFocusRef.current = true
  }, [])

  const releaseFocus = useCallback(() => {
    holdFocusRef.current = false
  }, [])

  const focusInput = useCallback(() => {
    if (!enabledRef.current || holdFocusRef.current) return
    requestAnimationFrame(() => {
      if (!enabledRef.current || holdFocusRef.current) return
      if (document.querySelector('[data-slot="dialog-content"]')) return
      const input = inputRef.current
      if (!input || input.disabled) return
      input.focus()
      const len = input.value.length
      input.setSelectionRange(len, len)
    })
  }, [])

  const lookupItemRef = useRef(lookupItem)
  lookupItemRef.current = lookupItem
  const lookupMultipleItemsRef = useRef(lookupMultipleItems)
  lookupMultipleItemsRef.current = lookupMultipleItems

  const processQueue = useCallback(async () => {
    if (processingRef.current) return

    const activeSessionId = sessionIdRef.current
    if (!activeSessionId) return

    processingRef.current = true
    setIsProcessing(true)
    let holdAfterFind = false
    let holdAfterMiss = false

    try {
      while (queueRef.current.length > 0) {
        const raw = queueRef.current.shift()
        if (!raw) continue

        const barcode = normalizeScannedBarcode(raw)
        if (!barcode) continue

        setStatusTone("processing")
        setStatusMessage(`Scanning ${barcode}…`)

        try {
          const lookupMultipleFn = lookupMultipleItemsRef.current ?? defaultLookupMultipleItems
          const items = await lookupMultipleFn(barcode, productCacheRef.current)
          if (!items || items.length === 0) {
            throw new Error(`Product not found for barcode: ${barcode}`)
          }

          if (items.length > 1) {
            setMultipleMatches({ barcode, candidates: items })
            setStatusTone("processing")
            setStatusMessage(`Multiple MRPs found for ${barcode} — select one`)
            lockedRef.current = true
            holdAfterFind = true
            queueRef.current = []
            break
          }

          const item = items[0]
          const result: PosScanResult = {
            name: item.name,
            barcode: item.barcode,
            quantity: item.quantity || 1,
            price: item.price,
            discountPercent: item.discountPercent ?? 0,
            ...(item.mrp && item.mrp > 0 ? { mrp: item.mrp } : {}),
            productId: item.productId,
            stock: item.stock,
          }
          setLastScan(result)
          setLastFailedBarcode(null)
          setNotFoundBarcode(null)
          setFlashKey((k) => k + 1)
          setStatusTone("success")
          setStatusMessage(`Press Enter to add ${item.name} — scan locked`)
          playScanFound()
          lockedRef.current = true
          holdAfterFind = true
          queueRef.current = []
          break
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Scan failed"
          const draftBlocked = msg === DRAFT_BILLING_BLOCKED_MESSAGE
          const notFound = msg.toLowerCase().includes("not found") && !draftBlocked
          if (!notFound && !draftBlocked) console.error(e)
          setLastFailedBarcode(barcode)
          setStatusTone("error")
          setStatusMessage(
            draftBlocked
              ? `✗ ${DRAFT_BILLING_BLOCKED_MESSAGE}`
              : notFound
                ? `✗ Barcode not in inventory: ${barcode}`
                : `✗ ${msg}`
          )
          if (notFound) {
            const loose = await findLooseProductByBarcode(barcode).catch(() => null)
            if (loose?.status === "active") {
              setLooseMatch(loose)
              setLastFailedBarcode(null)
              setNotFoundBarcode(null)
              setStatusTone("success")
              setStatusMessage(`${loose.name} — enter weight`)
              playScanFound()
              lockedRef.current = true
              holdAfterFind = true
              queueRef.current = []
              break
            }
            if (loose) {
              toast.error(`${loose.name} is inactive`)
              setStatusMessage(`${loose.name} is inactive`)
              playScanNotFound()
              holdAfterMiss = true
              queueRef.current = []
              break
            }
            playScanNotFound()
            setNotFoundBarcode(barcode)
            setNotFoundKey((k) => k + 1)
            lockedRef.current = true
            holdAfterMiss = true
            queueRef.current = []
            break
          }
          playScanNotFound()
          toast.error(draftBlocked ? DRAFT_BILLING_BLOCKED_MESSAGE : msg)
        }
      }
    } finally {
      processingRef.current = false
      setIsProcessing(false)
      clearScanInput()
      if (!holdAfterFind && !holdAfterMiss) focusInput()
    }
  }, [clearScanInput, focusInput])

  const enqueueScan = useCallback(
    (raw: string, options?: { explicit?: boolean }) => {
      if (!sessionIdRef.current) return
      if (lockedRef.current) return
      // Camera / programmatic scans while a dialog is open (enabled=false)
      if (!options?.explicit && !enabledRef.current) return
      const barcode = normalizeScannedBarcode(raw)
      if (!barcode) return

      showScanInField(barcode)
      queueRef.current.push(barcode)
      void processQueue()
    },
    [processQueue, showScanInField]
  )

  const submitScan = useCallback(
    (raw?: string) => {
      const value = raw ?? scanFieldValue ?? inputRef.current?.value ?? ""
      if (!value.trim()) return
      enqueueScan(value, { explicit: raw !== undefined && raw.trim().length > 0 })
    },
    [enqueueScan, scanFieldValue]
  )

  /** Clear stuck queue/processing and refocus — use when gun stops responding. */
  const recoverScanner = useCallback(() => {
    queueRef.current = []
    processingRef.current = false
    lockedRef.current = false
    setIsProcessing(false)
    clearScanInput()
    setStatusTone("idle")
    setStatusMessage("Ready to scan")
    setLastScan(null)
    setLastFailedBarcode(null)
    setNotFoundBarcode(null)
    setLooseMatch(null)
    focusInput()
  }, [clearScanInput, focusInput])

  // Keep scan input focused for barcode gun (unless user is in another field/dialog).
  useEffect(() => {
    if (!enabled) return

    const refocusIfNeeded = () => {
      if (holdFocusRef.current) return
      const active = document.activeElement
      if (active?.closest('[role="dialog"]')) return
      if (document.querySelector('[data-slot="dialog-content"]')) return
      if (active === inputRef.current) return
      if (active?.tagName === "INPUT" || active?.tagName === "TEXTAREA" || active?.tagName === "SELECT") {
        return
      }
      focusInput()
    }

    const intervalId = window.setInterval(refocusIfNeeded, 2500)
    const onVisibility = () => {
      if (document.visibilityState === "visible") refocusIfNeeded()
    }
    document.addEventListener("visibilitychange", onVisibility)

    return () => {
      window.clearInterval(intervalId)
      document.removeEventListener("visibilitychange", onVisibility)
    }
  }, [enabled, focusInput])

  return {
    inputRef,
    scanFieldValue,
    setScanFieldValue,
    submitScan,
    focusInput,
    holdFocus,
    releaseFocus,
    recoverScanner,
    isProcessing,
    statusMessage,
    statusTone,
    lastScan,
    lastFailedBarcode,
    notFoundBarcode,
    notFoundKey,
    flashKey,
    multipleMatches,
    clearMultipleMatches,
    looseMatch,
    clearLooseMatch,
    selectMrpCandidate,
    clearLastScan: () => {
      setLastScan(null)
      setStatusTone("idle")
      setStatusMessage("Ready to scan")
    },
    clearNotFound: () => {
      setNotFoundBarcode(null)
      setLastFailedBarcode(null)
      setStatusTone("idle")
      setStatusMessage("Ready to scan")
      lockedRef.current = false
    },
  }
}

async function defaultLookupMultipleItems(
  barcode: string,
  cache: BarcodeProductRef[]
): Promise<PosScanResult[]> {
  const products = await lookupProductsForBilling(barcode, cache.length ? cache : undefined)
  return products.map((product) => ({
    productId: product.productId,
    barcode: product.barcode,
    name: product.name,
    price: product.price,
    quantity: 1,
    discountPercent: product.discountPercent ?? 0,
    ...(product.mrp && product.mrp > 0 ? { mrp: product.mrp } : {}),
    stock: product.stock,
  }))
}

async function defaultLookupItem(barcode: string, cache: BarcodeProductRef[]): Promise<PosScanResult | null> {
  const products = await defaultLookupMultipleItems(barcode, cache)
  return products[0] ?? null
}
