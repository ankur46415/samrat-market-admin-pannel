"use client"

import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import Link from "next/link"
import { useRouter } from "next/navigation"
import {
  ArrowLeft,
  Camera,
  Check,
  CheckCircle2,
  Calculator,
  Clock,
  CloudOff,
  Keyboard,
  Loader2,
  Minus,
  Pencil,
  Phone,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  ScanBarcode,
  Search,
  Trash2,
  XCircle,
} from "lucide-react"
import { toast } from "sonner"
import { useSessionUser } from "@/lib/auth-session"
import { usePosSession } from "@/hooks/use-pos-session"
import { usePosScanner, type PosScanResult } from "@/hooks/use-pos-scanner"
import { PosMrpSelectDialog } from "@/components/live-billing/pos-mrp-select-dialog"
import { usePosCustomerLookup } from "@/hooks/use-pos-customer-lookup"
import {
  createCustomer,
  fetchCustomerByPhone,
} from "@/lib/features/customers/services/customer_lookup_service"
import { cachedToBarcodeRef, type CachedBillingProduct } from "@/lib/offline/product-cache"
import type { Customer } from "@/lib/types"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { cn } from "@/lib/utils"
import {
  cancelLiveBillingSession,
  clearAdminScanSessionStorage,
  commitLooseItemToSession,
  commitScannedItemToSession,
  completeLiveBillingSession,
  forceNewScannerBillingSession,
  getOrCreateScannerBillingSession,
  removeItemFromSession,
  updateSessionItemDiscount,
  updateSessionItemPrice,
  updateSessionItemQuantity,
  type CheckoutCustomerInfo,
  type LiveBillingLineItem,
} from "@/lib/features/live_billing_admin/services/live_billing_admin_service"
import { useLocalPosCart } from "@/lib/offline/use-local-pos-cart"
import { isLikelyNetworkError } from "@/lib/offline/offline-bills"
import { loadProductCache } from "@/lib/offline/product-cache"
import { enqueueOfflineBill, syncOneOfflineBill } from "@/lib/offline/sync-offline-bills"
import { useOnlineStatus } from "@/lib/offline/use-online-status"
import { generateOfflineBillNo, generateOnlineBillNo } from "@/lib/features/sales/bill-no"
import type { EditableLiveItem } from "@/components/live-billing/live-bill-items-editor"
import { PosLineDiscountCell } from "@/components/live-billing/pos-line-discount-cell"
import { PosManualItemDialog } from "@/components/live-billing/pos-manual-item-dialog"
import { PosNotFoundDialog } from "@/components/live-billing/pos-not-found-dialog"
import { CameraBarcodeScannerDialog } from "@/components/inventory/camera-barcode-scanner-dialog"
import { LooseWeightEntryDialog } from "@/components/loose-items/loose-weight-dialog"
import type { LooseBillingLine } from "@/lib/features/loose-items/models"
import {
  discountedUnitPrice,
  lineItemAmount,
  mrpDiscountPercent,
  mrpLineSaved,
} from "@/lib/billing/line-discount"
import type { ReceiptData } from "@/lib/printing/receipt-data"
import { attachCatalogMrp } from "@/lib/printing/receipt-data"
import { printReceiptInBrowser } from "@/lib/printing/receipt-html"
import { billPhoneLinked, shareBillOnWhatsApp } from "@/lib/printing/bill-whatsapp"
import { playScanLocked, unlockScanAudio } from "@/lib/pos-scan-sounds"

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) => {
      window.setTimeout(() => reject(new Error(label)), ms)
    }),
  ])
}

function formatCurrency(amount: number) {
  const rounded = Math.round((Number(amount) || 0) * 100) / 100
  const whole = Math.abs(rounded - Math.round(rounded)) < 0.001
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  }).format(rounded)
}

function looseLineAmount(item: {
  isLoose?: boolean
  amount?: number
  price: number
  quantity: number
  weightKg?: number
  ratePerKg?: number
  discountPercent?: number
}) {
  if (!item.isLoose) return lineItemAmount(item.quantity, item.price, item.discountPercent)
  const unchanged =
    item.amount != null && item.price === item.ratePerKg && item.quantity === item.weightKg
  const base = unchanged ? item.amount! : Math.round(item.quantity * item.price * 100) / 100
  const disc = Math.min(100, Math.max(0, item.discountPercent ?? 0))
  return Math.round(base * (1 - disc / 100) * 100) / 100
}

function looseWeightLabel(item: { weightGrams?: number; quantity: number }) {
  const grams = item.weightGrams && item.weightGrams > 0 ? item.weightGrams : Math.round(item.quantity * 1000)
  if (grams >= 1000 && Math.abs(grams % 1000) < 0.001) return `${grams / 1000} kg`
  return `${grams} g`
}

function formatChangeAmount(amount: number) {
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  }).format(amount)
}

function parseMoneyInput(value: string): number | null {
  const trimmed = value.replace(/,/g, "").trim()
  if (!trimmed) return null
  const n = Number(trimmed)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100) / 100
}

function formatClock(date: Date) {
  return date.toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit", second: "2-digit" })
}

const POS_CUSTOMER_STORAGE_PREFIX = "samrat_pos_customer_"

function normalizePosPhone(phone: string): string {
  const digits = phone.replace(/\D/g, "")
  if (digits.length >= 10) return digits.slice(-10)
  return ""
}

function posCustomerStorageKey(sessionId: string) {
  return `${POS_CUSTOMER_STORAGE_PREFIX}${sessionId}`
}

type StoredPosCustomer = { phone: string; name: string; customerId: string }

function readStoredPosCustomer(sessionId: string | null): StoredPosCustomer | null {
  if (!sessionId || typeof window === "undefined") return null
  try {
    const raw = sessionStorage.getItem(posCustomerStorageKey(sessionId))
    if (!raw) return null
    const parsed = JSON.parse(raw) as { phone?: string; name?: string; customerId?: string }
    const phone = normalizePosPhone(String(parsed.phone ?? ""))
    if (!phone) return null
    return {
      phone,
      name: String(parsed.name ?? "").trim(),
      customerId: String(parsed.customerId ?? "").trim(),
    }
  } catch {
    return null
  }
}

function writeStoredPosCustomer(
  sessionId: string | null,
  phone: string,
  name: string,
  customerId = ""
) {
  if (!sessionId || typeof window === "undefined") return
  const digits = normalizePosPhone(phone)
  if (!digits) {
    sessionStorage.removeItem(posCustomerStorageKey(sessionId))
    return
  }
  sessionStorage.setItem(
    posCustomerStorageKey(sessionId),
    JSON.stringify({ phone: digits, name: name.trim(), customerId: customerId.trim() })
  )
}

function readPosCustomerFromUrl(): StoredPosCustomer | null {
  if (typeof window === "undefined") return null
  const params = new URLSearchParams(window.location.search)
  const phone = normalizePosPhone(params.get("customerPhone") || "")
  const name = (params.get("customerName") || "").trim()
  const customerId = (params.get("customerId") || "").trim()
  if (!phone) return null
  return { phone, name, customerId }
}

type PosTerminalProps = {
  sessionId?: string | null
  mode?: "scan" | "checkout"
  onExit?: () => void
  initialCustomerPhone?: string
  initialCustomerName?: string
  initialCustomerId?: string
}

export function PosTerminal({
  sessionId: initialSessionId,
  mode = "scan",
  onExit,
  initialCustomerPhone,
  initialCustomerName,
  initialCustomerId,
}: PosTerminalProps) {
  const router = useRouter()
  const { user } = useSessionUser()
  const [sessionId, setSessionId] = useState<string | null>(initialSessionId ?? null)
  const [booting, setBooting] = useState(!initialSessionId)
  const [offlineMode, setOfflineMode] = useState(false)
  const [offlineBillNo, setOfflineBillNo] = useState(() => generateOfflineBillNo())
  const [view, setView] = useState<"billing" | "finalize">(mode === "checkout" ? "finalize" : "billing")
  const [acting, setActing] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(-1)
  const [removingId, setRemovingId] = useState<string | null>(null)
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [editingPrice, setEditingPrice] = useState("")
  const [pending, setPending] = useState<{
    barcode: string
    name: string
    price: number
    quantity: number
    discountPercent: number
    mrp?: number
    productId?: string
  } | null>(null)
  const [pendingEditing, setPendingEditing] = useState(false)
  const [addingPending, setAddingPending] = useState(false)
  const [notFoundAlert, setNotFoundAlert] = useState<string | null>(null)
  const [addingNotFound, setAddingNotFound] = useState(false)
  const [lastAddedBarcode, setLastAddedBarcode] = useState<string | null>(null)
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null)
  const [clock, setClock] = useState(() => new Date())
  const [pendingCustomerName, setPendingCustomerName] = useState(initialCustomerName?.trim() || "")
  const [printing, setPrinting] = useState(false)
  const [manualDialogOpen, setManualDialogOpen] = useState(false)
  const [cameraScanOpen, setCameraScanOpen] = useState(false)
  const [phoneDialogOpen, setPhoneDialogOpen] = useState(false)
  const [printDialogOpen, setPrintDialogOpen] = useState(false)
  const [calcDialogOpen, setCalcDialogOpen] = useState(false)
  const [calcTotalDraft, setCalcTotalDraft] = useState("")
  const [calcReceivedDraft, setCalcReceivedDraft] = useState("")
  const [printPhoneDraft, setPrintPhoneDraft] = useState("")
  const [printNameDraft, setPrintNameDraft] = useState("")
  const [printPaymentType, setPrintPaymentType] = useState<"cash" | "online">("cash")
  const [billPaymentMethod, setBillPaymentMethod] = useState<"cash" | "upi">("cash")
  const [nameDraft, setNameDraft] = useState("")
  const [phoneDraft, setPhoneDraft] = useState("NA")
  const [savingCustomer, setSavingCustomer] = useState(false)
  const [resettingScan, setResettingScan] = useState(false)
  const customerInputRef = useRef<HTMLInputElement>(null)

  const cashierName = user?.name || user?.email || "Cashier"

  const {
    customerPhone,
    setCustomerPhone,
    selectedCustomerId,
    setSelectedCustomerId,
    matchedCustomer,
    selectedCustomer,
    loading: customersLoading,
    attachMatchedCustomer,
  } = usePosCustomerLookup(view === "finalize")

  const [cachedProducts, setCachedProducts] = useState<CachedBillingProduct[]>([])
  const productCache = useMemo(
    () => cachedProducts.map(cachedToBarcodeRef),
    [cachedProducts]
  )

  const online = useOnlineStatus()
  const { items: liveItems, loading: liveItemsLoading, sessionStatus, totals: liveTotals } = usePosSession(
    offlineMode ? null : sessionId
  )

  const [cachedProductCount, setCachedProductCount] = useState(0)

  useEffect(() => {
    void loadProductCache().then((rows) => {
      setCachedProducts(rows)
      setCachedProductCount(rows.length)
      if (offlineMode && rows.length === 0) {
        toast.error("No products saved on this computer. Open billing once while online.")
      }
    })
  }, [offlineMode])
  const localCart = useLocalPosCart(offlineMode, sessionId)
  const items = offlineMode ? localCart.items : liveItems
  const itemsLoading = offlineMode ? localCart.loading : liveItemsLoading
  const totals = offlineMode ? localCart.totals : liveTotals
  const isActive = offlineMode || sessionStatus === "active"

  const scanLocked = Boolean(pending) || Boolean(notFoundAlert)

  const scanner = usePosScanner({
    sessionId,
    productCache: offlineMode ? productCache : undefined,
    enabled:
      isActive &&
      view === "billing" &&
      !manualDialogOpen &&
      !cameraScanOpen &&
      !phoneDialogOpen &&
      !printDialogOpen &&
      !calcDialogOpen &&
      !editingItemId &&
      !pendingEditing &&
      !scanLocked,
    locked: scanLocked,
    lookupItem: offlineMode ? (barcode, cache) => localCart.previewProduct(barcode, cache) : undefined,
    lookupMultipleItems: offlineMode
      ? (barcode, cache) => localCart.previewProducts(barcode, cache)
      : undefined,
  })

  const displayItems = useMemo(() => {
    return [...items].sort((a, b) => {
      if (lastAddedBarcode) {
        const aLast = a.looseLineKey === lastAddedBarcode || a.barcode === lastAddedBarcode
        const bLast = b.looseLineKey === lastAddedBarcode || b.barcode === lastAddedBarcode
        if (aLast !== bLast) return aLast ? -1 : 1
      }
      return (b.updatedAtMs ?? 0) - (a.updatedAtMs ?? 0)
    })
  }, [items, lastAddedBarcode])

  const currentItem = displayItems[0] ?? null

  useEffect(() => {
    if (scanner.flashKey <= 0 || !scanner.lastScan) return
    setPending({
      barcode: scanner.lastScan.barcode,
      name: scanner.lastScan.name,
      price: scanner.lastScan.price,
      quantity: scanner.lastScan.quantity || 1,
      discountPercent: scanner.lastScan.discountPercent ?? 0,
      ...(scanner.lastScan.mrp && scanner.lastScan.mrp > 0 ? { mrp: scanner.lastScan.mrp } : {}),
      ...(scanner.lastScan.productId ? { productId: scanner.lastScan.productId } : {}),
    })
    setPendingEditing(false)
    setSelectedIndex(0)
    scanner.inputRef.current?.blur()
  }, [scanner.flashKey, scanner.lastScan, scanner.inputRef])

  useEffect(() => {
    if (scanner.notFoundKey <= 0 || !scanner.notFoundBarcode) return
    setNotFoundAlert(scanner.notFoundBarcode)
    scanner.inputRef.current?.blur()
  }, [scanner.notFoundKey, scanner.notFoundBarcode, scanner.inputRef])

  const scannerFocusPaused =
    manualDialogOpen ||
    cameraScanOpen ||
    phoneDialogOpen ||
    printDialogOpen ||
    calcDialogOpen ||
    editingItemId != null ||
    pendingEditing ||
    scanLocked ||
    Boolean(scanner.multipleMatches) ||
    Boolean(scanner.looseMatch) ||
    view !== "billing" ||
    itemsLoading ||
    booting

  const focusScanInput = useCallback(() => {
    if (!scannerFocusPaused && isActive) {
      scanner.focusInput()
    }
  }, [isActive, scanner, scannerFocusPaused])

  const dismissPending = useCallback(() => {
    setPending(null)
    setPendingEditing(false)
    scanner.clearLastScan()
    scanner.focusInput()
  }, [scanner])

  const dismissNotFound = useCallback(() => {
    setNotFoundAlert(null)
    setAddingNotFound(false)
    scanner.clearNotFound()
    scanner.focusInput()
  }, [scanner])

  const addNotFoundToList = useCallback(
    async (input: { name: string; quantity: number; price: number }) => {
      if (!sessionId || !notFoundAlert || addingNotFound) return
      setAddingNotFound(true)
      try {
        const line = {
          barcode: notFoundAlert,
          name: input.name,
          quantity: input.quantity,
          price: input.price,
          discountPercent: 0,
        }
        if (offlineMode) await localCart.commitPending(line)
        else await commitScannedItemToSession(sessionId, line)
        setLastAddedBarcode(notFoundAlert)
        setSelectedIndex(0)
        toast.success(`Added ${input.name}`)
        setNotFoundAlert(null)
        scanner.clearNotFound()
        scanner.focusInput()
      } catch (error) {
        toast.error(error instanceof Error ? error.message : "Could not add this item")
      } finally {
        setAddingNotFound(false)
      }
    },
    [addingNotFound, localCart, notFoundAlert, offlineMode, scanner, sessionId]
  )

  const commitPending = useCallback(async () => {
    if (!pending || !sessionId || addingPending) return
    const name = pending.name.trim()
    if (!name) {
      toast.error("Enter a product name")
      return
    }
    if (!Number.isFinite(pending.price) || pending.price < 0) {
      toast.error("Enter a valid price")
      return
    }
    setAddingPending(true)
    try {
      if (offlineMode) await localCart.commitPending(pending)
      else await commitScannedItemToSession(sessionId, pending)
      setLastAddedBarcode(pending.barcode)
      setPending(null)
      setPendingEditing(false)
      scanner.clearLastScan()
      setSelectedIndex(0)
      toast.success(`Added ${name}`)
      scanner.focusInput()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not add this item")
    } finally {
      setAddingPending(false)
    }
  }, [addingPending, localCart, offlineMode, pending, scanner, sessionId])

  const scannerFocusRef = useRef(scanner.focusInput)
  scannerFocusRef.current = scanner.focusInput

  const normalizedCustomerPhone = customerPhone.trim() || "NA"
  const isWalkInPhone = normalizedCustomerPhone.toUpperCase() === "NA"
  const linkedCustomerName = selectedCustomer?.name || pendingCustomerName

  const applyCustomerPhone = useCallback(
    (phone: string, name = "", customerId = "") => {
      const digits = normalizePosPhone(phone)
      if (!digits) {
        setCustomerPhone("NA")
        setSelectedCustomerId(null)
        setPendingCustomerName("")
        writeStoredPosCustomer(sessionId, "", "")
        return
      }
      setCustomerPhone(digits)
      if (name.trim()) setPendingCustomerName(name.trim())
      if (customerId.trim()) setSelectedCustomerId(customerId.trim())
      writeStoredPosCustomer(sessionId, digits, name, customerId)
    },
    [sessionId, setCustomerPhone, setSelectedCustomerId]
  )

  const openPhoneDialog = () => {
    setPhoneDraft(isWalkInPhone ? "" : normalizedCustomerPhone)
    setNameDraft(selectedCustomer?.name || pendingCustomerName)
    setPhoneDialogOpen(true)
  }

  const saveCustomerPhone = async () => {
    const digits = normalizePosPhone(phoneDraft)
    if (!phoneDraft.replace(/\D/g, "")) {
      applyCustomerPhone("")
      setPhoneDialogOpen(false)
      toast.success("Phone set to NA (walk-in)")
      return
    }
    if (!digits) {
      toast.error("Enter a valid 10-digit phone number")
      return
    }
    const found = await fetchCustomerByPhone(digits)
    const name = (found?.name || nameDraft).trim()
    if (!found && !name) {
      toast.error("Enter customer name")
      return
    }
    try {
      setSavingCustomer(true)
      if (found) {
        applyCustomerPhone(digits, found.name, found.id)
        toast.success(`Customer linked: ${found.name}`)
      } else {
        const newId = await createCustomer({
          name,
          phone: digits,
          balance: 0,
          totalPurchases: 0,
        })
        applyCustomerPhone(digits, name, newId)
        toast.success(`Customer added: ${name}`)
      }
      setPhoneDialogOpen(false)
    } catch (e) {
      console.error(e)
      toast.error("Failed to save customer")
    } finally {
      setSavingCustomer(false)
    }
  }

  const currentBillNo =
    offlineMode || !sessionId ? offlineBillNo : generateOnlineBillNo(sessionId)

  const buildCurrentReceipt = useCallback((): ReceiptData | null => {
    if (items.length === 0) return null
    const phone = selectedCustomer?.phone ?? normalizedCustomerPhone
    const catalog = cachedProducts.map((p) => ({
      id: p.id,
      barcode: p.barcode,
      mrp: p.mrp,
      unit: p.unit,
    }))
    const receiptItems = attachCatalogMrp(
      items.map((i) => {
        const match = cachedProducts.find(
          (p) => p.id === i.barcode || (p.barcode && p.barcode === i.barcode)
        )
        const loose = Boolean(i.isLoose)
        return {
          name: loose ? `${i.name} (${looseWeightLabel(i)})` : i.name,
          quantity: loose ? (i.weightKg ?? i.quantity) : i.quantity,
          price: loose ? (i.ratePerKg ?? i.price) : discountedUnitPrice(i.price, i.discountPercent),
          basePrice: loose ? (i.ratePerKg ?? i.price) : i.price,
          discountPercent: i.discountPercent,
          mrp: loose ? undefined : i.mrp,
          unit: loose ? "kg" : match?.unit,
          total: looseLineAmount(i),
          barcode: i.barcode,
        }
      }),
      catalog
    )
    return {
      billNo: currentBillNo,
      date: new Date(),
      customerName: selectedCustomer?.name || pendingCustomerName || undefined,
      customerPhone: phone,
      items: receiptItems,
      subtotal: items.reduce((sum, i) => sum + i.quantity * i.price, 0),
      discount: totals.discountSaved,
      mrpSavings: totals.mrpSaved,
      total: totals.total,
      paymentMethod: billPaymentMethod === "upi" ? "online" : "cash",
      amountPaid: totals.total,
      change: 0,
    }
  }, [
    billPaymentMethod,
    cachedProducts,
    currentBillNo,
    items,
    normalizedCustomerPhone,
    pendingCustomerName,
    selectedCustomer,
    totals.discountSaved,
    totals.mrpSaved,
    totals.total,
  ])

  const printPhoneOk = normalizePosPhone(printPhoneDraft).length === 10
  const [printFoundCustomer, setPrintFoundCustomer] = useState<Customer | null>(null)

  useEffect(() => {
    const digits = normalizePosPhone(printPhoneDraft)
    if (digits.length !== 10) {
      setPrintFoundCustomer(null)
      return
    }
    let cancelled = false
    void fetchCustomerByPhone(digits).then((found) => {
      if (!cancelled) setPrintFoundCustomer(found)
    })
    return () => {
      cancelled = true
    }
  }, [printPhoneDraft])
  const printCanProceed =
    printPhoneOk && printNameDraft.trim().length > 0 && (printPaymentType === "cash" || printPaymentType === "online")

  const pauseScanForDialog = (event?: { preventDefault: () => void }) => {
    event?.preventDefault()
    scanner.holdFocus()
  }

  const openPrintDialog = () => {
    if (items.length === 0) {
      toast.error("Scan at least one product first")
      return
    }
    scanner.holdFocus()
    const phone = isWalkInPhone ? "" : normalizedCustomerPhone
    setPrintPhoneDraft(phone)
    setPrintNameDraft(selectedCustomer?.name || pendingCustomerName || "")
    if (phone) {
      void fetchCustomerByPhone(phone).then((found) => {
        if (found) setPrintNameDraft(found.name)
      })
    }
    setPrintPaymentType("cash")
    setPrintDialogOpen(true)
  }

  const openCalculateDialog = () => {
    if (items.length === 0) {
      toast.error("Scan at least one product first")
      return
    }
    scanner.holdFocus()
    setCalcTotalDraft(String(totals.total))
    setCalcReceivedDraft("")
    setCalcDialogOpen(true)
  }

  const calcTotalAmount = parseMoneyInput(calcTotalDraft)
  const calcReceivedAmount = parseMoneyInput(calcReceivedDraft)
  const calcPayToCustomer =
    calcTotalAmount == null || calcReceivedAmount == null
      ? null
      : Math.max(0, Math.round((calcReceivedAmount - calcTotalAmount) * 100) / 100)
  const calcBalanceDue =
    calcTotalAmount == null || calcReceivedAmount == null
      ? null
      : Math.max(0, Math.round((calcTotalAmount - calcReceivedAmount) * 100) / 100)

  const confirmPrintBill = async () => {
    if (!printCanProceed) return
    const digits = normalizePosPhone(printPhoneDraft)
    const name = printNameDraft.trim()
    const found = await fetchCustomerByPhone(digits)
    if (!found && !name) {
      toast.error("Enter customer name")
      return
    }
    try {
      setSavingCustomer(true)
      if (found) {
        applyCustomerPhone(digits, found.name, found.id)
      } else {
        const newId = await createCustomer({
          name,
          phone: digits,
          balance: 0,
          totalPurchases: 0,
        })
        applyCustomerPhone(digits, name, newId)
      }
      setBillPaymentMethod(printPaymentType === "online" ? "upi" : "cash")
      setPrintDialogOpen(false)
    } catch (e) {
      console.error(e)
      toast.error("Failed to save customer")
      return
    } finally {
      setSavingCustomer(false)
    }

    const receipt = buildCurrentReceipt()
    if (!receipt) {
      toast.error("Scan at least one product first")
      return
    }
    const paymentLabel = printPaymentType === "online" ? "online" : "cash"
    try {
      setPrinting(true)
      printReceiptInBrowser({
        ...receipt,
        paymentMethod: paymentLabel,
        customerName: found?.name || name,
        customerPhone: digits,
      })
    } catch (e) {
      console.error(e)
      toast.error(e instanceof Error ? e.message : "Print failed")
    } finally {
      setPrinting(false)
    }
  }

  const shareCurrentBillOnWhatsApp = () => {
    const receipt = buildCurrentReceipt()
    if (!receipt) {
      toast.error("Scan at least one product first")
      return
    }
    if (!shareBillOnWhatsApp(receipt)) {
      toast.error("Link a customer phone on this bill first")
      return
    }
  }

  const confirmShareWhatsApp = async () => {
    if (!printCanProceed) return
    const digits = normalizePosPhone(printPhoneDraft)
    const name = printNameDraft.trim()
    const found = await fetchCustomerByPhone(digits)
    if (!found && !name) {
      toast.error("Enter customer name")
      return
    }
    try {
      setSavingCustomer(true)
      if (found) {
        applyCustomerPhone(digits, found.name, found.id)
      } else {
        const newId = await createCustomer({
          name,
          phone: digits,
          balance: 0,
          totalPurchases: 0,
        })
        applyCustomerPhone(digits, name, newId)
      }
      setBillPaymentMethod(printPaymentType === "online" ? "upi" : "cash")
      setPrintDialogOpen(false)
    } catch (e) {
      console.error(e)
      toast.error("Failed to save customer")
      return
    } finally {
      setSavingCustomer(false)
    }

    const receipt = buildCurrentReceipt()
    if (!receipt) {
      toast.error("Scan at least one product first")
      return
    }
    const paymentLabel = printPaymentType === "online" ? "online" : "cash"
    if (
      !shareBillOnWhatsApp({
        ...receipt,
        paymentMethod: paymentLabel,
        customerName: found?.name || name,
        customerPhone: digits,
      })
    ) {
      toast.error("Could not open WhatsApp for this phone")
    }
  }

  const skipPrintBill = async () => {
    applyCustomerPhone("")
    setPendingCustomerName("NA")
    setBillPaymentMethod("cash")
    setPrintPaymentType("cash")
    setPrintDialogOpen(false)

    const receipt = buildCurrentReceipt()
    if (!receipt) {
      toast.error("Scan at least one product first")
      return
    }
    try {
      setPrinting(true)
      printReceiptInBrowser({
        ...receipt,
        paymentMethod: "cash",
        customerName: "NA",
        customerPhone: "NA",
      })
    } catch (e) {
      console.error(e)
      toast.error(e instanceof Error ? e.message : "Print failed")
    } finally {
      setPrinting(false)
    }
  }

  useEffect(() => {
    const t = setInterval(() => setClock(new Date()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    const unlock = () => unlockScanAudio()
    window.addEventListener("pointerdown", unlock, { once: true })
    window.addEventListener("keydown", unlock, { once: true })
    return () => {
      window.removeEventListener("pointerdown", unlock)
      window.removeEventListener("keydown", unlock)
    }
  }, [])

  useEffect(() => {
    if (!scanLocked || view !== "billing") return
    let burst = 0
    let burstTimer: number | null = null
    let warned = false

    const warnLocked = () => {
      if (warned) return
      warned = true
      playScanLocked()
      toast.warning("Add or Remove this item before scanning the next")
      window.setTimeout(() => {
        warned = false
      }, 1600)
    }

    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('[role="dialog"]')) return
      if (target.closest("[data-pending-card]")) return
      if (e.ctrlKey || e.metaKey || e.altKey) return

      const isChar = e.key.length === 1 && /[\dA-Za-z]/.test(e.key)
      if (isChar) {
        e.preventDefault()
        e.stopPropagation()
        burst += 1
        if (burstTimer) window.clearTimeout(burstTimer)
        burstTimer = window.setTimeout(() => {
          burst = 0
        }, 200)
        if (burst >= 4) warnLocked()
        return
      }

      if (e.key === "Enter" && burst >= 3) {
        e.preventDefault()
        e.stopPropagation()
        burst = 0
        warnLocked()
      }
    }

    window.addEventListener("keydown", onKeyDown, true)
    return () => {
      window.removeEventListener("keydown", onKeyDown, true)
      if (burstTimer) window.clearTimeout(burstTimer)
    }
  }, [scanLocked, view])

  useEffect(() => {
    if (offlineMode) setOfflineBillNo(generateOfflineBillNo())
  }, [offlineMode, sessionId])

  useEffect(() => {
    if (initialSessionId) {
      setSessionId(initialSessionId)
      setBooting(false)
      return
    }

    let cancelled = false
    async function boot() {
      try {
        setBooting(true)
        if (!navigator.onLine) {
          setOfflineMode(true)
          if (!cancelled) {
            setSessionId(`offline-${crypto.randomUUID()}`)
            toast.warning("No network. Billing from saved products. Bills go to Offline Billing.")
          }
          return
        }
        const bootSession = async () =>
          withTimeout(
            getOrCreateScannerBillingSession(cashierName),
            20000,
            "POS session timeout"
          )

        let id: string | null = null
        try {
          id = await bootSession()
        } catch {
          clearAdminScanSessionStorage()
          id = await bootSession()
        }

        if (!cancelled) {
          setOfflineMode(false)
          setSessionId(id)
        }
      } catch (e) {
        const msg = e instanceof Error ? e.message : ""
        if (msg.includes("timeout")) {
          console.warn("POS session boot slow; using offline billing.", e)
        } else {
          console.error(e)
        }
        if (!cancelled) {
          setOfflineMode(true)
          setSessionId(`offline-${crypto.randomUUID()}`)
          toast.warning("Could not reach server. Switched to offline billing.")
        }
      } finally {
        if (!cancelled) setBooting(false)
      }
    }
    void boot()
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSessionId])

  useEffect(() => {
    if (scannerFocusPaused || !isActive) return
    requestAnimationFrame(() => scannerFocusRef.current())
  }, [isActive, scannerFocusPaused])

  useEffect(() => {
    const fromUrl = readPosCustomerFromUrl()
    const fromProps =
      normalizePosPhone(initialCustomerPhone || "")
        ? {
            phone: normalizePosPhone(initialCustomerPhone || ""),
            name: (initialCustomerName || "").trim(),
            customerId: (initialCustomerId || "").trim(),
          }
        : null
    const stored = readStoredPosCustomer(sessionId)
    const source = fromUrl || fromProps || stored
    if (source) applyCustomerPhone(source.phone, source.name, source.customerId)
  }, [applyCustomerPhone, initialCustomerId, initialCustomerName, initialCustomerPhone, sessionId])

  useEffect(() => {
    if (!sessionId || isWalkInPhone) return
    writeStoredPosCustomer(sessionId, normalizedCustomerPhone, pendingCustomerName, selectedCustomerId || "")
  }, [isWalkInPhone, normalizedCustomerPhone, pendingCustomerName, selectedCustomerId, sessionId])

  useEffect(() => {
    if (matchedCustomer) {
      setSelectedCustomerId(matchedCustomer.id)
      setPendingCustomerName(matchedCustomer.name)
      writeStoredPosCustomer(sessionId, normalizedCustomerPhone, matchedCustomer.name, matchedCustomer.id)
    }
  }, [matchedCustomer, normalizedCustomerPhone, sessionId, setSelectedCustomerId])

  useEffect(() => {
    if (editingItemId && !items.some((i) => i.itemDocId === editingItemId)) {
      setEditingItemId(null)
    }
  }, [editingItemId, items])

  const handleResetScan = useCallback(async () => {
    setResettingScan(true)
    try {
      scanner.recoverScanner()
      setEditingItemId(null)
      setSelectedIndex(-1)
      setPending(null)
      setPendingEditing(false)
      setNotFoundAlert(null)
      setAddingNotFound(false)
      setLastAddedBarcode(null)

      if (!isActive) {
        if (offlineMode) {
          await localCart.clearCart()
          setSessionId(`offline-${crypto.randomUUID()}`)
          toast.success("New offline scan session — ready to scan")
        } else {
          const id = await forceNewScannerBillingSession(cashierName)
          setSessionId(id)
          toast.success("New scan session started — ready to scan")
        }
      } else {
        toast.success("Scanner reset — ready to scan")
      }

      focusScanInput()
    } catch (e) {
      console.error(e)
      toast.error("Failed to reset scanner")
    } finally {
      setResettingScan(false)
    }
  }, [cashierName, focusScanInput, isActive, localCart, offlineMode, scanner])

  const handleRemove = useCallback(
    async (item: EditableLiveItem) => {
      if (!sessionId || !isActive) return
      setRemovingId(item.itemDocId)
      try {
        if (offlineMode) await localCart.removeItem(item.itemDocId)
        else await removeItemFromSession(sessionId, item.itemDocId)
        if (editingItemId === item.itemDocId) setEditingItemId(null)
        focusScanInput()
      } catch (e) {
        console.error(e)
        toast.error("Failed to remove item")
      } finally {
        setRemovingId(null)
      }
    },
    [editingItemId, focusScanInput, isActive, localCart, offlineMode, sessionId]
  )

  const addLooseWeight = useCallback(
    async (line: LooseBillingLine) => {
      if (!sessionId) throw new Error("Billing session is not ready")
      if (offlineMode) await localCart.commitLooseLine(line)
      else await commitLooseItemToSession(sessionId, line)
      setLastAddedBarcode(line.lineKey)
      setSelectedIndex(0)
      toast.success(
        `${line.productName} added · ${looseWeightLabel({ weightGrams: line.weightGrams, quantity: line.weightKg })} · ${formatCurrency(line.amount)}`
      )
      scanner.clearLooseMatch()
    },
    [localCart, offlineMode, scanner, sessionId]
  )

  const handleQtyChange = useCallback(
    async (item: EditableLiveItem, delta: number) => {
      if (!sessionId || !isActive || item.isLoose) return
      const nextQty = item.quantity + delta
      if (nextQty <= 0) {
        if (!window.confirm(`Remove "${item.name}" from bill?`)) return
      }

      setUpdatingItemId(item.itemDocId)
      try {
        if (offlineMode) await localCart.updateQuantity(item.itemDocId, nextQty)
        else await updateSessionItemQuantity(sessionId, item.itemDocId, nextQty)
        if (nextQty <= 0) setEditingItemId(null)
      } catch (e) {
        console.error(e)
        toast.error("Failed to update quantity")
      } finally {
        setUpdatingItemId(null)
      }
    },
    [isActive, localCart, offlineMode, sessionId]
  )

  const handlePriceSave = useCallback(
    async (item: EditableLiveItem) => {
      if (!sessionId || !isActive) return
      const nextPrice = parseFloat(editingPrice)
      if (!Number.isFinite(nextPrice) || nextPrice < 0) {
        toast.error("Enter a valid rate")
        return
      }
      if (nextPrice === item.price) return

      setUpdatingItemId(item.itemDocId)
      try {
        if (offlineMode) await localCart.updatePrice(item.itemDocId, nextPrice)
        else await updateSessionItemPrice(sessionId, item.itemDocId, nextPrice)
        toast.success("Rate updated")
      } catch (e) {
        console.error(e)
        toast.error("Failed to update rate")
      } finally {
        setUpdatingItemId(null)
      }
    },
    [editingPrice, isActive, localCart, offlineMode, sessionId]
  )

  const handleDiscountChange = useCallback(
    async (item: EditableLiveItem, discountPercent: number) => {
      if (!sessionId || !isActive) return
      if (discountPercent === item.discountPercent) return

      setUpdatingItemId(item.itemDocId)
      try {
        if (offlineMode) await localCart.updateDiscount(item.itemDocId, discountPercent)
        else await updateSessionItemDiscount(sessionId, item.itemDocId, discountPercent)
      } catch (e) {
        console.error(e)
        toast.error("Failed to update discount")
      } finally {
        setUpdatingItemId(null)
      }
    },
    [isActive, localCart, offlineMode, sessionId]
  )

  const toggleEditItem = useCallback(
    (item: EditableLiveItem) => {
      if (editingItemId === item.itemDocId) {
        void handlePriceSave(item)
        setEditingItemId(null)
        focusScanInput()
        return
      }
      if (editingItemId) {
        const prev = items.find((i) => i.itemDocId === editingItemId)
        if (prev) void handlePriceSave(prev)
      }
      setEditingItemId(item.itemDocId)
      setEditingPrice(String(item.price))
    },
    [editingItemId, focusScanInput, handlePriceSave, items]
  )

  const handleCancel = useCallback(async () => {
    if (!sessionId) {
      onExit?.()
      router.push("/generate-bill")
      return
    }
    if (!window.confirm("Cancel this bill? All scanned items will be discarded.")) return

    try {
      setActing(true)
      if (offlineMode) {
        await localCart.clearCart()
      } else {
        await cancelLiveBillingSession(sessionId)
      }
      toast.success("Bill cancelled")
      onExit?.()
      router.push("/generate-bill")
    } catch (e) {
      console.error(e)
      toast.error("Failed to cancel bill")
    } finally {
      setActing(false)
    }
  }, [localCart, offlineMode, onExit, router, sessionId])

  const billingCustomer = (): CheckoutCustomerInfo => {
    const customerName = (selectedCustomer?.name || pendingCustomerName || "").trim()
    if (isWalkInPhone) {
      return { customerPhone: normalizedCustomerPhone || "NA", customerName: customerName || "NA" }
    }
    return {
      customerPhone: selectedCustomer?.phone || normalizedCustomerPhone,
      ...(selectedCustomer?.id || selectedCustomerId
        ? { customerId: selectedCustomer?.id || selectedCustomerId || undefined }
        : {}),
      ...(customerName ? { customerName } : {}),
    }
  }

  const catalogMrpFor = (barcode: string, existing?: number) => {
    if (existing && existing > 0) return existing
    const match = cachedProducts.find(
      (p) => p.id === barcode || (p.barcode && p.barcode.trim() === barcode)
    )
    return match?.mrp && match.mrp > 0 ? match.mrp : undefined
  }

  const itemsAsLineItems = (): LiveBillingLineItem[] =>
    items.map((item) => {
      const mrp = catalogMrpFor(item.barcode, item.mrp)
      return {
        barcode: item.barcode,
        name: item.name,
        price: item.price,
        quantity: item.quantity,
        discountPercent: item.discountPercent,
        ...(mrp ? { mrp } : {}),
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
      }
    })

  const handleComplete = useCallback(async () => {
    if (!sessionId || totals.lines === 0) {
      toast.error("Scan at least one product before completing")
      return
    }
    try {
      setActing(true)
      const customer = billingCustomer()

      if (offlineMode) {
        const bill = await enqueueOfflineBill({
          items: localCart.lineItems.map((item) => {
            const mrp = catalogMrpFor(item.barcode, item.mrp)
            return { ...item, ...(mrp ? { mrp } : {}) }
          }),
          customer,
          source: "offline_pos",
          liveSessionId: sessionId || undefined,
          billNo: currentBillNo,
        })
        await localCart.clearCart()
        if (navigator.onLine) {
          try {
            await syncOneOfflineBill(bill.id)
            toast.success("Bill completed and synced")
          } catch {
            toast.success("Saved to Offline Billing. Will sync when online.")
          }
        } else {
          toast.success("Saved to Offline Billing. Will sync when online.")
        }
        onExit?.()
        router.push("/generate-bill")
        return
      }

      try {
        const result = await completeLiveBillingSession(sessionId, customer, billPaymentMethod)
        toast.success(result.billNo ? `Bill ${result.billNo} completed` : "Bill completed")
      } catch (e) {
        console.error(e)
        await enqueueOfflineBill({
          items: itemsAsLineItems(),
          customer,
          source: "complete_failed",
          liveSessionId: sessionId,
          billNo: currentBillNo,
        })
        toast.success(
          isLikelyNetworkError(e)
            ? "Network issue. Bill saved to Offline Billing."
            : "Could not complete online. Bill saved to Offline Billing."
        )
      }
      onExit?.()
      router.push("/generate-bill")
    } catch (e) {
      console.error(e)
      toast.error(e instanceof Error ? e.message : "Failed to complete bill")
    } finally {
      setActing(false)
    }
  }, [
    currentBillNo,
    isWalkInPhone,
    items,
    localCart,
    normalizedCustomerPhone,
    offlineMode,
    onExit,
    pendingCustomerName,
    router,
    selectedCustomer,
    selectedCustomerId,
    sessionId,
    totals.lines,
    billPaymentMethod,
  ])

  const goFinalize = useCallback(() => {
    if (totals.lines === 0) {
      toast.error("Scan at least one product first")
      return
    }
    setView("finalize")
  }, [totals.lines])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement
      if (target.closest('[role="dialog"]')) return

      const tag = target.tagName
      const inFormField =
        tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable
      const inCustomerField = tag === "INPUT" && view === "finalize"

      if (e.key === "F3") {
        e.preventDefault()
        void handleResetScan()
        return
      }

      if (e.key === "F2") {
        e.preventDefault()
        setView("billing")
        focusScanInput()
        return
      }

      if (e.key === "F10") {
        if (inFormField) return
        e.preventDefault()
        if (view === "billing") goFinalize()
        else void handleComplete()
        return
      }

      if (e.key === "Escape") {
        if (inFormField || manualDialogOpen) return
        e.preventDefault()
        if (view === "finalize") {
          setView("billing")
          focusScanInput()
        } else {
          void handleCancel()
        }
        return
      }

      if (view === "billing" && pending && e.key === "Enter") {
        const inPendingCard = Boolean(target.closest("[data-pending-card]"))
        const scanEmpty = !(scanner.scanFieldValue ?? "").trim()
        if (inPendingCard || (!inFormField && scanEmpty) || (inFormField && scanEmpty)) {
          e.preventDefault()
          void commitPending()
          return
        }
      }

      if (view === "billing" && !inCustomerField && !inFormField) {
        if (e.key === "Delete" && displayItems.length > 0) {
          e.preventDefault()
          const idx = selectedIndex >= 0 ? selectedIndex : 0
          const item = displayItems[idx]
          if (item) void handleRemove(item)
          return
        }

        if (e.key === "ArrowDown" && displayItems.length > 0) {
          e.preventDefault()
          setSelectedIndex((i) => Math.min(displayItems.length - 1, i < 0 ? 0 : i + 1))
          return
        }

        if (e.key === "ArrowUp" && displayItems.length > 0) {
          e.preventDefault()
          setSelectedIndex((i) => Math.max(0, i < 0 ? 0 : i - 1))
        }
      }
    }

    window.addEventListener("keydown", onKeyDown)
    return () => window.removeEventListener("keydown", onKeyDown)
  }, [commitPending, displayItems, focusScanInput, goFinalize, handleCancel, handleComplete, handleRemove, handleResetScan, manualDialogOpen, pending, scanner.scanFieldValue, selectedIndex, view])

  if (booting || !sessionId) {
    return (
      <div className="flex min-h-[60vh] items-center justify-center">
        <div className="flex flex-col items-center gap-4 text-muted-foreground">
          <Loader2 className="h-10 w-10 animate-spin text-primary" />
          <p className="text-sm font-medium tracking-wide uppercase">Starting POS Terminal…</p>
        </div>
      </div>
    )
  }

  const statusColors = {
    idle: "text-muted-foreground",
    success: "text-success",
    error: "text-destructive",
    processing: "text-warning",
  } as const

  return (
    <div className="flex min-h-[calc(100vh-8rem)] flex-col overflow-hidden rounded-xl border border-border/80 bg-card shadow-lg shadow-black/[0.04]">
      {/* Top bar */}
      <header className="flex shrink-0 items-center justify-between gap-4 border-b border-border/60 bg-muted/25 px-4 py-3 md:px-6">
        <div className="flex min-w-0 items-center gap-3">
          <Button variant="ghost" size="icon" className="shrink-0" asChild>
            <Link href="/generate-bill">
              <ArrowLeft className="h-5 w-5" />
            </Link>
          </Button>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <Receipt className="h-5 w-5 shrink-0 text-primary" />
              <h1 className="truncate text-lg font-semibold tracking-tight md:text-xl">Scan & Generate Bill</h1>
            </div>
            <p className="truncate text-xs text-muted-foreground">
              {view === "billing"
                ? offlineMode
                  ? `Offline Billing · ${cachedProductCount.toLocaleString("en-IN")} products cached`
                  : `Billing Terminal · ${cachedProductCount.toLocaleString("en-IN")} products cached`
                : "Payment & Finalize"}{" "}
              · {cashierName}
            </p>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-3">
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="gap-1.5 border-primary/30 bg-primary/5 text-primary hover:bg-primary/10"
            onClick={openPhoneDialog}
          >
            <Phone className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Customer Phone</span>
            <span className="sm:hidden">Phone</span>
            {!isWalkInPhone ? (
              <Badge variant="secondary" className="ml-0.5 hidden font-mono text-[10px] md:inline-flex">
                {normalizedCustomerPhone}
              </Badge>
            ) : null}
          </Button>
          <Badge
            variant="outline"
            className={cn(
              "hidden gap-1.5 lg:inline-flex",
              offlineMode || !online
                ? "border-amber-400/50 bg-amber-500/10 text-amber-700 dark:text-amber-400"
                : "border-primary/30 bg-primary/10 text-primary"
            )}
          >
            {offlineMode || !online ? (
              <>
                <CloudOff className="h-3.5 w-3.5" />
                Offline · {cachedProductCount.toLocaleString("en-IN")} cached
              </>
            ) : (
              <>
                <span className="relative flex h-2 w-2">
                  <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-75" />
                  <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
                </span>
                {isActive ? "Scanner Live" : sessionStatus}
              </>
            )}
          </Badge>
          <div className="flex items-center gap-1.5 text-sm tabular-nums text-muted-foreground">
            <Clock className="h-4 w-4" />
            {formatClock(clock)}
          </div>
        </div>
      </header>

      <Dialog open={phoneDialogOpen} onOpenChange={setPhoneDialogOpen}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle>Customer Phone</DialogTitle>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="pos-header-phone">10-digit mobile number</Label>
              <Input
                id="pos-header-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                placeholder="9876543210"
                value={phoneDraft}
                onChange={(e) => {
                  const next = e.target.value.replace(/\D/g, "").slice(0, 10)
                  setPhoneDraft(next)
                  if (next.length === 10) {
                    void fetchCustomerByPhone(next).then((found) => {
                      if (found) setNameDraft(found.name)
                    })
                  }
                }}
                autoFocus
              />
            </div>
            {normalizePosPhone(phoneDraft) ? (
              <div className="space-y-1.5">
                <Label htmlFor="pos-header-name">Customer name</Label>
                <Input
                  id="pos-header-name"
                  placeholder="Ask and enter customer name"
                  value={nameDraft}
                  onChange={(e) => setNameDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault()
                      void saveCustomerPhone()
                    }
                  }}
                />
              </div>
            ) : (
              <p className="text-xs text-muted-foreground">
                Leave empty and save to use <span className="font-mono">NA</span> for walk-in customers.
              </p>
            )}
          </div>
          <DialogFooter className="gap-2 sm:gap-0">
            <Button type="button" variant="outline" onClick={() => setPhoneDialogOpen(false)}>
              Cancel
            </Button>
            <Button type="button" disabled={savingCustomer} onClick={() => void saveCustomerPhone()}>
              {savingCustomer ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
              Save
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={printDialogOpen}
        onOpenChange={(open) => {
          setPrintDialogOpen(open)
          if (!open) {
            scanner.releaseFocus()
            focusScanInput()
          }
        }}
      >
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Print bill</DialogTitle>
            <DialogDescription>
              Enter customer phone and name, or Skip to print as walk-in (name and phone NA, payment Cash).
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="print-bill-phone">Phone *</Label>
              <Input
                id="print-bill-phone"
                type="tel"
                inputMode="numeric"
                maxLength={10}
                placeholder="9876543210"
                value={printPhoneDraft}
                onChange={(e) => {
                  const next = e.target.value.replace(/\D/g, "").slice(0, 10)
                  setPrintPhoneDraft(next)
                  if (next.length === 10) {
                    void fetchCustomerByPhone(next).then((found) => {
                      setPrintNameDraft(found?.name ?? "")
                    })
                  }
                }}
                autoFocus
              />
              {printPhoneOk ? (
                <p className="text-xs text-muted-foreground">
                  {printFoundCustomer
                    ? `Existing customer: ${printFoundCustomer.name}`
                    : "New customer — enter name to continue."}
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">10-digit mobile number required.</p>
              )}
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="print-bill-name">Name *</Label>
              <Input
                id="print-bill-name"
                placeholder="Customer name"
                value={printNameDraft}
                onChange={(e) => setPrintNameDraft(e.target.value)}
              />
              {!printFoundCustomer && printPhoneOk && !printNameDraft.trim() ? (
                <p className="text-xs text-amber-700">Name is required for a new customer.</p>
              ) : null}
            </div>
            <div className="space-y-1.5">
              <Label>Payment type *</Label>
              <Select
                value={printPaymentType}
                onValueChange={(value) => setPrintPaymentType(value as "cash" | "online")}
              >
                <SelectTrigger className="w-full">
                  <SelectValue placeholder="Cash" />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="cash">Cash</SelectItem>
                  <SelectItem value="online">Online</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          <DialogFooter className="gap-2 sm:justify-between">
            <Button type="button" variant="ghost" onClick={() => setPrintDialogOpen(false)}>
              Cancel
            </Button>
            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={savingCustomer || printing}
                onClick={() => void skipPrintBill()}
              >
                {printing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Skip
              </Button>
              <Button
                type="button"
                variant="secondary"
                disabled={!printCanProceed || savingCustomer || printing}
                onClick={() => void confirmShareWhatsApp()}
              >
                {savingCustomer ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Share WhatsApp
              </Button>
              <Button
                type="button"
                disabled={!printCanProceed || savingCustomer || printing}
                onClick={() => void confirmPrintBill()}
              >
                {savingCustomer || printing ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                Proceed
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={calcDialogOpen}
        onOpenChange={(open) => {
          setCalcDialogOpen(open)
          if (!open) {
            scanner.releaseFocus()
            focusScanInput()
          }
        }}
      >
        <DialogContent
          className="sm:max-w-md"
          onOpenAutoFocus={(e) => {
            e.preventDefault()
            window.setTimeout(() => document.getElementById("calc-received-amount")?.focus(), 0)
          }}
          onCloseAutoFocus={(e) => e.preventDefault()}
          onPointerDownOutside={(e) => {
            if ((e.target as HTMLElement | null)?.closest("[data-pos-scan-input]")) {
              e.preventDefault()
            }
          }}
        >
          <DialogHeader>
            <DialogTitle>Calculate</DialogTitle>
            <DialogDescription>
              Enter the cash received to see how much to return to the customer.
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-2">
            <div className="space-y-1.5">
              <Label htmlFor="calc-total-amount">Total Amount</Label>
              <Input
                id="calc-total-amount"
                type="number"
                inputMode="decimal"
                min="0"
                step="1"
                value={calcTotalDraft}
                onChange={(e) => setCalcTotalDraft(e.target.value)}
              />
              <p className="text-xs text-muted-foreground">Filled from this bill. You can change it if needed.</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="calc-received-amount">Recieved Amount</Label>
              <Input
                id="calc-received-amount"
                type="number"
                inputMode="decimal"
                min="0"
                step="1"
                placeholder="1000"
                value={calcReceivedDraft}
                onChange={(e) => setCalcReceivedDraft(e.target.value)}
              />
            </div>
            <div className="rounded-xl border border-border/70 bg-muted/30 px-4 py-3">
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Pay To Customer</p>
              <p className="mt-1 text-3xl font-bold tabular-nums tracking-tight text-foreground">
                {calcPayToCustomer == null ? "—" : formatChangeAmount(calcPayToCustomer)}
              </p>
              {calcBalanceDue != null && calcBalanceDue > 0 ? (
                <p className="mt-1 text-sm text-amber-700">Balance due: {formatChangeAmount(calcBalanceDue)}</p>
              ) : null}
            </div>
          </div>
          <DialogFooter>
            <Button type="button" onClick={() => setCalcDialogOpen(false)}>
              Done
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        {/* Main cart area */}
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          {view === "billing" && (
            <div className="shrink-0 border-b border-border/60 bg-muted/15 px-4 py-4 md:px-6">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start">
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    if (pending) {
                      void commitPending()
                      return
                    }
                    const value = scanner.scanFieldValue.trim()
                    if (value) scanner.submitScan(value)
                  }}
                  className="relative min-w-0 flex-1"
                >
                  <ScanBarcode className="pointer-events-none absolute left-4 top-1/2 h-5 w-5 -translate-y-1/2 text-primary" />
                  <input
                    ref={scanner.inputRef}
                    data-pos-scan-input=""
                    value={scanner.scanFieldValue}
                    onChange={(e) => scanner.setScanFieldValue(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key !== "Enter") return
                      e.preventDefault()
                      e.stopPropagation()
                      if (pending) {
                        void commitPending()
                        return
                      }
                      const value = e.currentTarget.value.trim()
                      if (value) scanner.submitScan(value)
                    }}
                    readOnly={scanner.isProcessing || scanLocked || Boolean(scanner.looseMatch)}
                    disabled={!isActive || scanLocked || Boolean(scanner.looseMatch)}
                    autoComplete="off"
                    autoCorrect="off"
                    autoCapitalize="off"
                    spellCheck={false}
                    placeholder={
                      notFoundAlert
                        ? "Dismiss the item-not-found alert to scan again"
                        : scanLocked
                          ? "Add or Remove this item first — scan is locked"
                          : "Scan gun, type barcode, or use Camera scan on mobile…"
                    }
                    className={cn(
                      "h-12 w-full rounded-lg border-2 bg-background pl-12 pr-4 font-mono text-base text-foreground placeholder:text-muted-foreground focus:outline-none focus:ring-2",
                      scanner.statusTone === "error"
                        ? "border-destructive focus:border-destructive focus:ring-destructive/25"
                        : "border-primary/30 focus:border-primary focus:ring-primary/20",
                      scanLocked && "cursor-not-allowed opacity-60"
                    )}
                  />
                </form>
                <div className="flex shrink-0 flex-col gap-2 sm:flex-row sm:flex-wrap">
                  <Button
                    type="button"
                    variant="default"
                    disabled={!isActive || scanner.isProcessing || scanLocked}
                    className="h-12 gap-2 px-4 sm:h-11"
                    title={
                      scanLocked
                        ? "Add or Remove the current item before scanning another"
                        : "Use phone camera when barcode gun is unavailable"
                    }
                    onClick={() => setCameraScanOpen(true)}
                  >
                    <Camera className="h-5 w-5" />
                    Camera scan
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    disabled={resettingScan || acting}
                    className="gap-2 sm:h-11"
                    title="Use if barcode gun stops scanning (F3)"
                    onClick={() => void handleResetScan()}
                  >
                    {resettingScan ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <RotateCcw className="h-4 w-4" />
                    )}
                    New Scan
                  </Button>
                  <PosManualItemDialog
                    sessionId={sessionId}
                    disabled={!isActive}
                    onOpenChange={setManualDialogOpen}
                    onAdded={focusScanInput}
                    addItem={
                      offlineMode
                        ? async (_id, input) => localCart.addManual(input)
                        : undefined
                    }
                  />
                </div>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1">
                <p className={cn("truncate text-sm font-medium transition-colors", statusColors[scanner.statusTone])}>
                  {scanner.isProcessing && <Loader2 className="mr-1.5 inline h-3.5 w-3.5 animate-spin" />}
                  {scanner.statusMessage}
                </p>
                <p className="w-full text-xs text-muted-foreground sm:w-auto">
                  {notFoundAlert
                    ? "Scan is locked until you dismiss the item-not-found alert."
                    : scanLocked
                      ? "Scan gun and camera are locked until you Add or Remove this card."
                      : "On mobile, open this page in the browser and tap Camera scan — HTTPS required for camera access."}
                </p>
                {scanner.statusTone === "error" && scanner.lastFailedBarcode ? (
                  <Link
                    href={`/inventory/add?barcode=${encodeURIComponent(scanner.lastFailedBarcode)}&returnTo=${encodeURIComponent(`/generate-bill/scan${sessionId ? `?sessionId=${sessionId}` : ""}`)}`}
                    className="shrink-0 text-xs font-semibold text-primary underline-offset-2 hover:underline"
                  >
                    Add product to inventory
                  </Link>
                ) : null}
              </div>
            </div>
          )}

          {/* Cart table */}
          <div className="flex-1 overflow-auto px-4 py-3 md:px-6">
            {itemsLoading ? (
              <div className="flex h-40 items-center justify-center text-muted-foreground">
                <Loader2 className="mr-2 h-6 w-6 animate-spin" /> Loading cart…
              </div>
            ) : items.length === 0 && !pending ? (
              <div className="flex h-full min-h-[200px] flex-col items-center justify-center gap-3 text-muted-foreground">
                <ScanBarcode className="h-12 w-12 opacity-40" />
                <p className="text-lg font-medium text-foreground">No items scanned</p>
                <p className="text-sm">Scan barcode, then press Enter to add — or use Add Other</p>
              </div>
            ) : (
              <>
              {pending ? (
                <div
                  data-pending-card
                  key={`${pending.barcode}-${scanner.flashKey}`}
                  className="mb-4 rounded-2xl border-2 border-primary bg-primary/10 p-5 shadow-md ring-2 ring-primary/25"
                >
                  <p className="text-xs font-bold uppercase tracking-[0.18em] text-primary">Current item</p>
                  {pendingEditing ? (
                    <div className="mt-3 grid gap-3 sm:grid-cols-3">
                      <label className="sm:col-span-3">
                        <span className="text-[11px] font-semibold uppercase text-muted-foreground">Name</span>
                        <Input
                          value={pending.name}
                          autoFocus
                          onChange={(e) => setPending({ ...pending, name: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key !== "Enter") return
                            e.preventDefault()
                            e.stopPropagation()
                            void commitPending()
                          }}
                          className="mt-1 h-11 text-lg font-bold"
                        />
                      </label>
                      <label>
                        <span className="text-[11px] font-semibold uppercase text-muted-foreground">Qty</span>
                        <Input
                          type="number"
                          min={1}
                          value={pending.quantity}
                          onChange={(e) => setPending({ ...pending, quantity: Math.max(1, Math.floor(Number(e.target.value) || 1)) })}
                          onKeyDown={(e) => {
                            if (e.key !== "Enter") return
                            e.preventDefault()
                            e.stopPropagation()
                            void commitPending()
                          }}
                          className="mt-1 h-11 font-bold tabular-nums"
                        />
                      </label>
                      <label>
                        <span className="text-[11px] font-semibold uppercase text-muted-foreground">Rate</span>
                        <Input
                          type="number"
                          min={0}
                          value={pending.price}
                          onChange={(e) => setPending({ ...pending, price: Number(e.target.value) })}
                          onKeyDown={(e) => {
                            if (e.key !== "Enter") return
                            e.preventDefault()
                            e.stopPropagation()
                            void commitPending()
                          }}
                          className="mt-1 h-11 font-bold tabular-nums"
                        />
                      </label>
                      <div>
                        <span className="text-[11px] font-semibold uppercase text-muted-foreground">Amount</span>
                        <p className="mt-2 text-2xl font-extrabold tabular-nums">
                          {formatCurrency(lineItemAmount(pending.quantity, pending.price, pending.discountPercent))}
                        </p>
                      </div>
                    </div>
                  ) : (
                    <>
                      <p className="mt-1 text-2xl font-extrabold leading-tight text-foreground md:text-3xl">
                        {pending.name}
                      </p>
                      <p className="mt-1 font-mono text-sm text-muted-foreground">{pending.barcode}</p>
                      <div className="mt-4 flex flex-wrap items-end gap-x-6 gap-y-2">
                        <div>
                          <p className="text-[11px] font-semibold uppercase text-muted-foreground">Qty</p>
                          <p className="text-3xl font-extrabold tabular-nums text-primary">{pending.quantity}</p>
                        </div>
                        <div>
                          <p className="text-[11px] font-semibold uppercase text-muted-foreground">Rate</p>
                          <p className="text-xl font-bold tabular-nums">{formatCurrency(pending.price)}</p>
                        </div>
                        <div className="ml-auto text-right">
                          <p className="text-[11px] font-semibold uppercase text-muted-foreground">Amount</p>
                          <p className="text-3xl font-extrabold tabular-nums text-foreground">
                            {formatCurrency(lineItemAmount(pending.quantity, pending.price, pending.discountPercent))}
                          </p>
                        </div>
                      </div>
                    </>
                  )}
                  <p className="mt-3 text-sm text-muted-foreground">
                    Press Enter or Add. Scan stays locked until you add or remove this item.
                  </p>
                  <div className="mt-4 flex flex-wrap gap-2">
                    <Button type="button" className="h-11 min-w-[7rem] font-bold" disabled={addingPending} onClick={() => void commitPending()}>
                      {addingPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}
                      Add
                    </Button>
                    <Button type="button" variant="outline" className="h-11 min-w-[7rem] font-semibold" disabled={addingPending} onClick={() => setPendingEditing((on) => !on)}>
                      {pendingEditing ? "Done" : "Edit"}
                    </Button>
                    <Button type="button" variant="destructive" className="h-11 min-w-[7rem] font-semibold" disabled={addingPending} onClick={dismissPending}>
                      Remove
                    </Button>
                  </div>
                </div>
              ) : null}
              {items.length === 0 ? null : (
              <table className="w-full text-left">
                <thead className="sticky top-0 z-10 bg-card/95 backdrop-blur">
                  <tr className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground">
                    <th className="w-10 pb-2 pl-1">#</th>
                    <th className="pb-2">Product</th>
                    <th className="w-16 pb-2 text-right">Qty</th>
                    <th className="w-24 pb-2 text-right">Rate</th>
                    <th className="w-28 pb-2 text-right">Discount</th>
                    <th className="w-28 pb-2 text-right">Amount</th>
                    {isActive ? <th className="w-16 pb-2 text-right">Edit</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {displayItems.map((item, idx) => {
                    const isLast =
                      Boolean(lastAddedBarcode) &&
                      (item.looseLineKey === lastAddedBarcode || item.barcode === lastAddedBarcode)
                    const isSelected = idx === selectedIndex
                    const isEditing = editingItemId === item.itemDocId
                    const isUpdating = updatingItemId === item.itemDocId
                    return (
                      <tr
                        key={item.itemDocId}
                        className={cn(
                          "border-b border-border/60 transition-colors",
                          isSelected && !isEditing && "bg-muted/60",
                          isEditing && "bg-primary/5 ring-1 ring-primary/20",
                          isLast && !isEditing && "bg-primary/10 ring-2 ring-primary/40",
                          scanner.flashKey > 0 && isLast && !isEditing && "duration-500"
                        )}
                        onClick={() => !isEditing && setSelectedIndex(idx)}
                      >
                        <td className="py-3 pl-1 text-sm tabular-nums text-muted-foreground">{idx + 1}</td>
                        <td className="py-3 pr-2">
                          <p className={cn("leading-snug text-foreground", isLast ? "text-lg font-extrabold" : "font-medium")}>
                            {item.name}
                            {item.barcode.startsWith("OTHER-") ? (
                              <span className="ml-1.5 rounded bg-muted px-1.5 py-0.5 text-[10px] font-semibold uppercase text-muted-foreground">
                                Other
                              </span>
                            ) : null}
                          </p>
                          <p className="mt-0.5 font-mono text-xs text-muted-foreground">{item.barcode}</p>
                          {item.isLoose ? (
                            <p className="mt-1 text-xs font-semibold text-foreground">
                              {looseWeightLabel(item)} · {formatCurrency(item.ratePerKg ?? item.price)}/kg
                            </p>
                          ) : null}
                          {item.mrp &&
                          item.mrp > discountedUnitPrice(item.price, item.discountPercent) ? (
                            <p className="mt-1 text-[11px] font-semibold text-primary">
                              MRP {formatCurrency(item.mrp)} · −
                              {mrpDiscountPercent(
                                item.mrp,
                                discountedUnitPrice(item.price, item.discountPercent)
                              )}
                              % off MRP
                            </p>
                          ) : null}
                        </td>
                        <td className="py-3 text-right">
                          {item.isLoose ? (
                            <span className="text-sm font-semibold tabular-nums text-primary">{looseWeightLabel(item)}</span>
                          ) : isEditing ? (
                            <div className="inline-flex items-center gap-1">
                              <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="h-8 w-8 shrink-0"
                                disabled={isUpdating}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleQtyChange(item, -1)
                                }}
                              >
                                <Minus className="h-4 w-4" />
                              </Button>
                              <span className="min-w-[2rem] text-center text-lg font-bold tabular-nums text-primary">
                                {isUpdating ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : item.quantity}
                              </span>
                              <Button
                                type="button"
                                variant="outline"
                                size="icon"
                                className="h-8 w-8 shrink-0"
                                disabled={isUpdating}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  void handleQtyChange(item, 1)
                                }}
                              >
                                <Plus className="h-4 w-4" />
                              </Button>
                            </div>
                          ) : (
                            <span className="text-lg font-bold tabular-nums text-primary">{item.quantity}</span>
                          )}
                        </td>
                        <td className="py-3 text-right">
                          {isEditing ? (
                            <Input
                              type="number"
                              min={0}
                              step={1}
                              value={editingPrice}
                              disabled={isUpdating}
                              onClick={(e) => e.stopPropagation()}
                              onChange={(e) => setEditingPrice(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                  e.preventDefault()
                                  void handlePriceSave(item)
                                }
                              }}
                              onBlur={() => void handlePriceSave(item)}
                              className="ml-auto h-9 w-24 text-right tabular-nums"
                            />
                          ) : (
                            <div className="text-right">
                              <span className="tabular-nums text-muted-foreground">{formatCurrency(item.price)}</span>
                              {item.discountPercent > 0 ? (
                                <p className="text-[11px] font-medium text-primary">
                                  → {formatCurrency(discountedUnitPrice(item.price, item.discountPercent))}
                                </p>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="py-3 text-right">
                          {isActive ? (
                            <PosLineDiscountCell
                              item={item}
                              disabled={!isActive}
                              updating={isUpdating}
                              onChange={(row, pct) => void handleDiscountChange(row, pct)}
                            />
                          ) : item.discountPercent > 0 ? (
                            <span className="text-sm font-medium text-primary">−{item.discountPercent}%</span>
                          ) : (
                            <span className="text-sm text-muted-foreground">—</span>
                          )}
                        </td>
                        <td className="py-3 text-right font-semibold tabular-nums text-foreground">
                          {formatCurrency(looseLineAmount(item))}
                        </td>
                        {isActive ? (
                          <td className="py-3 text-right">
                            <div className="inline-flex items-center gap-0.5">
                              <button
                                type="button"
                                className={cn(
                                  "rounded-lg p-1.5 transition-colors",
                                  isEditing
                                    ? "bg-primary/10 text-primary hover:bg-primary/20"
                                    : "text-muted-foreground hover:bg-muted hover:text-foreground"
                                )}
                                disabled={isUpdating}
                                onClick={(e) => {
                                  e.stopPropagation()
                                  toggleEditItem(item)
                                }}
                                title={isEditing ? "Done editing" : "Edit qty & rate"}
                              >
                                {isEditing ? <Check className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
                              </button>
                              {isEditing ? (
                                <button
                                  type="button"
                                  className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive"
                                  disabled={removingId === item.itemDocId || isUpdating}
                                  onClick={(e) => {
                                    e.stopPropagation()
                                    void handleRemove(item)
                                  }}
                                  title="Remove line"
                                >
                                  {removingId === item.itemDocId ? (
                                    <Loader2 className="h-4 w-4 animate-spin" />
                                  ) : (
                                    <Trash2 className="h-4 w-4" />
                                  )}
                                </button>
                              ) : null}
                            </div>
                          </td>
                        ) : null}
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              )}
              </>
            )}
          </div>

          {/* Keyboard hints */}
          <div className="shrink-0 border-t border-border/60 bg-muted/15 px-4 py-2 md:px-6">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-muted-foreground">
              <span className="inline-flex items-center gap-1">
                <Keyboard className="h-3 w-3" /> Shortcuts:
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">F3</kbd> New Scan
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">F2</kbd> Scan
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">F10</kbd> Pay
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">Esc</kbd> Back / Cancel
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">Del</kbd> Remove line
              </span>
              <span>
                <kbd className="rounded border border-border bg-muted px-1.5 py-0.5 text-foreground">↑↓</kbd> Select
              </span>
            </div>
          </div>
        </div>

        {view === "finalize" || items.length > 0 ? (
        <aside className="flex w-full shrink-0 flex-col border-t border-border/60 bg-muted/10 lg:w-[340px] lg:border-l lg:border-t-0 xl:w-[380px]">
          <div className="border-b border-border/60 p-5">
            <p className="mb-1 text-xs font-semibold uppercase tracking-widest text-muted-foreground">Grand Total</p>
            <p className="text-4xl font-bold tabular-nums tracking-tight text-foreground xl:text-5xl">
              {formatCurrency(totals.total)}
            </p>
            <div className="mt-4 grid grid-cols-2 gap-3">
              <div className="rounded-lg border border-border/60 bg-background px-3 py-2">
                <p className="text-[10px] uppercase text-muted-foreground">Lines</p>
                <p className="text-xl font-bold tabular-nums">{totals.lines}</p>
              </div>
              <div className="rounded-lg border border-border/60 bg-background px-3 py-2">
                <p className="text-[10px] uppercase text-muted-foreground">Total Qty</p>
                <p className="text-xl font-bold tabular-nums">{totals.qty}</p>
              </div>
            </div>
            {totals.mrpSaved > 0 ? (
              <p className="mt-3 text-sm font-semibold text-green-700 dark:text-green-400">
                MRP savings: −{formatCurrency(totals.mrpSaved)}
              </p>
            ) : null}
            {totals.discountSaved > 0 ? (
              <p className={cn("text-sm text-primary", totals.mrpSaved > 0 ? "mt-1" : "mt-3")}>
                Bill discount: −{formatCurrency(totals.discountSaved)}
              </p>
            ) : null}
          </div>

          {view === "finalize" ? (
            <div className="flex-1 space-y-4 overflow-auto p-5">
              <div>
                <Label htmlFor="pos-customer-phone" className="text-xs uppercase tracking-wide text-muted-foreground">
                  Customer Phone
                </Label>
                <div className="mt-2 flex gap-2">
                  <Input
                    ref={customerInputRef}
                    id="pos-customer-phone"
                    type="tel"
                    placeholder="NA or 9876543210"
                    value={customerPhone}
                    onChange={(e) => {
                      setCustomerPhone(e.target.value)
                      setSelectedCustomerId(null)
                    }}
                  />
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    className="shrink-0"
                    disabled={isWalkInPhone}
                    onClick={() => {
                      if (attachMatchedCustomer()) {
                        if (matchedCustomer) setPendingCustomerName(matchedCustomer.name)
                        toast.success("Customer attached")
                      } else if (linkedCustomerName && !isWalkInPhone) {
                        toast.success(`Customer attached: ${linkedCustomerName}`)
                      } else if (!isWalkInPhone) {
                        toast.error("Customer not found")
                      }
                    }}
                  >
                    <Search className="h-4 w-4" />
                  </Button>
                </div>
                <p className="mt-1.5 text-xs text-muted-foreground">
                  Default is <span className="font-mono">NA</span> for walk-in. Enter a phone number to link a customer.
                </p>
              </div>

              {customersLoading ? (
                <div className="h-16 animate-pulse rounded-lg bg-muted" />
              ) : linkedCustomerName && !isWalkInPhone ? (
                <div className="rounded-xl border border-primary/30 bg-primary/5 p-4">
                  <p className="text-xs uppercase tracking-wide text-primary">Customer</p>
                  <p className="mt-1 font-semibold text-foreground">{linkedCustomerName}</p>
                  <p className="text-sm text-muted-foreground">{normalizedCustomerPhone}</p>
                </div>
              ) : !isWalkInPhone ? (
                <p className="text-xs text-muted-foreground">
                  Use <span className="font-medium">Customer Phone</span> at the top to add name with this number.
                </p>
              ) : (
                <p className="text-xs text-muted-foreground">Walk-in bill — phone saved as NA in sales history</p>
              )}
            </div>
          ) : (
            <div className="flex-1 p-5">
              {currentItem && lastAddedBarcode ? (
                <div className="rounded-xl border border-border/70 bg-background p-4">
                  <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Last added</p>
                  <p className="mt-1 font-semibold leading-snug text-foreground">{currentItem.name}</p>
                  <p className="mt-1 text-sm tabular-nums text-muted-foreground">
                    {currentItem.isLoose
                      ? `${looseWeightLabel(currentItem)} · ${formatCurrency(currentItem.ratePerKg ?? currentItem.price)}/kg · ${formatCurrency(looseLineAmount(currentItem))}`
                      : `Qty ${currentItem.quantity} · ${formatCurrency(lineItemAmount(currentItem.quantity, currentItem.price, currentItem.discountPercent))}`}
                  </p>
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">Approved items and totals appear here.</p>
              )}
            </div>
          )}

          <div className="shrink-0 space-y-2 border-t border-border/60 bg-muted/15 p-5">
            <Button
              variant="outline"
              className="h-12 w-full text-base font-semibold"
              disabled={totals.lines === 0 || acting}
              onPointerDown={(e) => {
                if (e.button !== 0 || totals.lines === 0 || acting) return
                pauseScanForDialog(e)
                openCalculateDialog()
              }}
              onClick={openCalculateDialog}
            >
              <Calculator className="mr-2 h-5 w-5" />
              Calculate
            </Button>
            <Button
              variant="secondary"
              className="h-12 w-full text-base font-semibold"
              disabled={totals.lines === 0 || printing || acting}
              onPointerDown={(e) => {
                if (e.button !== 0 || totals.lines === 0 || printing || acting) return
                pauseScanForDialog(e)
                openPrintDialog()
              }}
              onClick={openPrintDialog}
            >
              {printing ? (
                <Loader2 className="mr-2 h-5 w-5 animate-spin" />
              ) : (
                <Printer className="mr-2 h-5 w-5" />
              )}
              Print this bill
            </Button>
            <Button
              variant="outline"
              className="h-12 w-full text-base font-semibold"
              disabled={
                totals.lines === 0 ||
                acting ||
                isWalkInPhone ||
                !billPhoneLinked(normalizedCustomerPhone)
              }
              onClick={shareCurrentBillOnWhatsApp}
            >
              Share bill on WhatsApp
            </Button>

            {view === "billing" ? (
              <>
                <Button className="h-12 w-full text-base font-semibold" disabled={!isActive || totals.lines === 0 || acting} onClick={goFinalize}>
                  <CheckCircle2 className="mr-2 h-5 w-5" />
                  Pay & Complete
                  <span className="ml-auto text-xs font-normal opacity-70">F10</span>
                </Button>
                <Button variant="outline" className="w-full" disabled={acting} onClick={() => void handleCancel()}>
                  <XCircle className="mr-2 h-4 w-4" />
                  Cancel Bill
                </Button>
              </>
            ) : (
              <>
                <Button
                  className="h-12 w-full text-base font-semibold"
                  disabled={!isActive || acting || totals.lines === 0}
                  onClick={() => void handleComplete()}
                >
                  {acting ? <Loader2 className="mr-2 h-5 w-5 animate-spin" /> : <CheckCircle2 className="mr-2 h-5 w-5" />}
                  Complete Bill — {formatCurrency(totals.total)}
                  <span className="ml-auto text-xs font-normal opacity-70">F10</span>
                </Button>
                <Button
                  variant="outline"
                  className="w-full"
                  disabled={acting}
                  onClick={() => {
                    setView("billing")
                    focusScanInput()
                  }}
                >
                  <ArrowLeft className="mr-2 h-4 w-4" />
                  Back to Scan
                  <span className="ml-auto text-xs opacity-60">Esc</span>
                </Button>
              </>
            )}
          </div>
        </aside>
        ) : null}
      </div>

      <PosMrpSelectDialog
        open={Boolean(scanner.multipleMatches)}
        barcode={scanner.multipleMatches?.barcode ?? null}
        candidates={scanner.multipleMatches?.candidates ?? []}
        onSelect={(candidate: PosScanResult) => {
          scanner.selectMrpCandidate(candidate)
        }}
        onDismiss={() => {
          scanner.clearMultipleMatches()
          focusScanInput()
        }}
      />

      <LooseWeightEntryDialog
        product={scanner.looseMatch}
        open={Boolean(scanner.looseMatch)}
        onOpenChange={(open) => {
          if (!open) {
            scanner.clearLooseMatch()
            focusScanInput()
          }
        }}
        onAdd={addLooseWeight}
      />

      <PosNotFoundDialog
        open={Boolean(notFoundAlert)}
        barcode={notFoundAlert}
        adding={addingNotFound}
        onDismiss={dismissNotFound}
        onAddToList={addNotFoundToList}
      />

      <CameraBarcodeScannerDialog
        open={cameraScanOpen}
        onOpenChange={(open) => {
          setCameraScanOpen(open)
          if (!open) focusScanInput()
        }}
        title="Scan products for bill"
        toastOnScan={false}
        onScan={(code) => {
          if (scanLocked || scanner.multipleMatches || scanner.looseMatch) {
            playScanLocked()
            toast.warning("Add or Remove this item before scanning the next")
            setCameraScanOpen(false)
            return
          }
          scanner.submitScan(code)
          setCameraScanOpen(false)
          focusScanInput()
        }}
      />
    </div>
  )
}
