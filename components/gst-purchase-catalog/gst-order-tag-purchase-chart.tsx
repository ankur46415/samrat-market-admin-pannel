"use client"

import { useEffect, useMemo, useState } from "react"
import { Bar, BarChart, CartesianGrid, Cell, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts"
import { BarChart3, Download, IndianRupee, Loader2, Package, Percent } from "lucide-react"
import type { GstPurchaseCatalog, GstSaleRecordPercents } from "@/lib/features/gst-purchase-catalog/models"
import {
  ALL_GST_FILTER,
  ALL_ORDER_TAGS,
  DEFAULT_GST_PERCENTS,
  defaultCatalogOrderTag,
  gstFilterLabel,
  gstWiseReportData,
  purchaseTotalsByCatalogGroup,
  clampIntegerMargin,
  earnedProfitAmount,
  gstSaleCarryStock,
  maxIntegerMarginPercent,
  mrpProfitPercent,
  profitableAmount,
  roundMoney,
  saleAmountFromMrp,
  uniqueCatalogGstFilters,
  uniqueCatalogOrderTags,
} from "@/lib/features/gst-purchase-catalog/models"
import { downloadGstSaleRecordReport, downloadGstWiseSaleReport, downloadGstWiseSummaryReport } from "@/lib/features/gst-purchase-catalog/pdf-export"
import { chartFillAt } from "@/lib/chart-colors"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"

function formatProfitPercent(mrpValue: number, taxable: number): string {
  const pct = mrpProfitPercent(mrpValue, taxable)
  if (pct == null) return "—"
  return `${pct.toFixed(2)}%`
}

function formatInr(n: number): string {
  return `₹${n.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`
}

function formatAxisInr(n: number): string {
  if (n >= 10_000_000) return `₹${(n / 10_000_000).toFixed(1)}Cr`
  if (n >= 100_000) return `₹${(n / 100_000).toFixed(1)}L`
  if (n >= 1000) return `₹${(n / 1000).toFixed(1)}k`
  return `₹${n}`
}

export function GstOrderTagPurchaseChart({
  catalogs,
  gstPercents = DEFAULT_GST_PERCENTS,
  saleRecordPercents = {},
  onSaveSaleRecordPercents,
  marginPercents = {},
  onSaveMarginPercents,
  previousSalePercents = {},
  onSavePreviousSalePercents,
  previousMarginPercents = {},
  onSavePreviousMarginPercents,
  onSelectedTagChange,
}: {
  catalogs: GstPurchaseCatalog[]
  gstPercents?: number[]
  saleRecordPercents?: GstSaleRecordPercents
  onSaveSaleRecordPercents?: (next: GstSaleRecordPercents) => Promise<void>
  marginPercents?: GstSaleRecordPercents
  onSaveMarginPercents?: (next: GstSaleRecordPercents) => Promise<void>
  previousSalePercents?: GstSaleRecordPercents
  onSavePreviousSalePercents?: (next: GstSaleRecordPercents) => Promise<void>
  previousMarginPercents?: GstSaleRecordPercents
  onSavePreviousMarginPercents?: (next: GstSaleRecordPercents) => Promise<void>
  onSelectedTagChange?: (tag: string) => void
}) {
  const tags = useMemo(() => uniqueCatalogOrderTags(catalogs), [catalogs])
  const [selectedTag, setSelectedTag] = useState(() => defaultCatalogOrderTag(tags) || ALL_ORDER_TAGS)
  const [selectedGst, setSelectedGst] = useState(ALL_GST_FILTER)
  const [exporting, setExporting] = useState<"summary" | "full" | "record" | null>(null)
  const [fullReportOpen, setFullReportOpen] = useState(false)
  const [salePercentDrafts, setSalePercentDrafts] = useState<Record<string, string>>({})
  const [marginDrafts, setMarginDrafts] = useState<Record<string, string>>({})
  const [previousSalePercentDrafts, setPreviousSalePercentDrafts] = useState<Record<string, string>>({})
  const [previousMarginDrafts, setPreviousMarginDrafts] = useState<Record<string, string>>({})

  useEffect(() => {
    onSelectedTagChange?.(selectedTag)
  }, [selectedTag, onSelectedTagChange])

  useEffect(() => {
    if (selectedTag === ALL_ORDER_TAGS) return
    if (tags.includes(selectedTag)) return
    setSelectedTag(defaultCatalogOrderTag(tags) || ALL_ORDER_TAGS)
  }, [tags, selectedTag])

  const gstOptions = useMemo(
    () => uniqueCatalogGstFilters(catalogs, selectedTag),
    [catalogs, selectedTag]
  )

  useEffect(() => {
    if (selectedGst === ALL_GST_FILTER) return
    if (gstOptions.includes(selectedGst)) return
    setSelectedGst(ALL_GST_FILTER)
  }, [gstOptions, selectedGst])

  const showGstWise = selectedGst === ALL_GST_FILTER

  const groupRows = useMemo(
    () => purchaseTotalsByCatalogGroup(catalogs, selectedTag, selectedGst),
    [catalogs, selectedTag, selectedGst]
  )
  const gstReport = useMemo(
    () => gstWiseReportData(catalogs, selectedTag, gstPercents),
    [catalogs, selectedTag, gstPercents]
  )
  const gstRows = gstReport.slabs

  const rows = showGstWise ? gstRows : groupRows
  const grandTotal = useMemo(
    () => (showGstWise
      ? gstRows.reduce((sum, row) => sum + row.taxable, 0)
      : groupRows.reduce((sum, row) => sum + row.total, 0)),
    [showGstWise, gstRows, groupRows]
  )
  const gstAmountTotal = useMemo(
    () => gstRows.reduce((sum, row) => sum + row.gstAmount, 0),
    [gstRows]
  )
  const exclusiveTaxableTotal = useMemo(
    () => roundMoney(grandTotal - (showGstWise ? gstAmountTotal : 0)),
    [grandTotal, showGstWise, gstAmountTotal]
  )
  const saleTotal = useMemo(
    () => gstRows.reduce((sum, row) => sum + row.saleValue, 0),
    [gstRows]
  )
  const saleRecordRows = useMemo(() => {
    const tagPercents = saleRecordPercents[selectedTag] ?? {}
    const tagMargins = marginPercents[selectedTag] ?? {}
    return gstRows.map((row) => {
      const drafted = Number(salePercentDrafts[row.gstKey])
      const salePercent = Number.isFinite(drafted) && drafted > 0
        ? drafted
        : Number(tagPercents[row.gstKey]) || 0
      const maxMargin = maxIntegerMarginPercent(row.saleValue, row.taxable)
      const draftedMargin = Number(marginDrafts[row.gstKey])
      const marginSource = Number.isFinite(draftedMargin)
        ? draftedMargin
        : Number(tagMargins[row.gstKey]) || 0
      const marginPercent = clampIntegerMargin(marginSource, maxMargin)
      const profitAmount = profitableAmount(row.taxable, marginPercent)
      return {
        ...row,
        salePercent,
        saleAmount: saleAmountFromMrp(profitAmount, salePercent),
        maxMargin,
        marginPercent,
        profitAmount,
        earnedProfit: earnedProfitAmount(row.taxable, marginPercent, salePercent),
      }
    })
  }, [gstRows, saleRecordPercents, marginPercents, selectedTag, salePercentDrafts, marginDrafts])
  const saleRecordAmountTotal = useMemo(
    () => saleRecordRows.reduce((sum, row) => sum + row.saleAmount, 0),
    [saleRecordRows]
  )
  const profitableAmountTotal = useMemo(
    () => saleRecordRows.reduce((sum, row) => sum + row.profitAmount, 0),
    [saleRecordRows]
  )
  const earnedProfitTotal = useMemo(
    () => saleRecordRows.reduce((sum, row) => sum + row.earnedProfit, 0),
    [saleRecordRows]
  )
  const stockRows = useMemo(
    () => gstSaleCarryStock(catalogs, tags, gstPercents, saleRecordPercents, previousSalePercents, {
      gstFilter: selectedGst,
      draftTag: selectedTag,
      salePercentDrafts,
      previousSalePercentDrafts,
    }),
    [catalogs, tags, gstPercents, saleRecordPercents, previousSalePercents, salePercentDrafts, previousSalePercentDrafts, selectedTag, selectedGst]
  )
  const stockIncludingTotal = useMemo(() => stockRows.reduce((sum, row) => sum + row.includingGst, 0), [stockRows])
  const stockTaxableTotal = useMemo(() => stockRows.reduce((sum, row) => sum + row.taxable, 0), [stockRows])
  const stockGstTotal = useMemo(() => stockRows.reduce((sum, row) => sum + row.gstAmount, 0), [stockRows])
  const stockMrpTotal = useMemo(() => stockRows.reduce((sum, row) => sum + row.mrpValue, 0), [stockRows])
  const previousStockBaseRows = useMemo(
    () => gstSaleCarryStock(
      catalogs,
      tags,
      gstPercents,
      saleRecordPercents,
      previousSalePercents,
      { untilTagExclusive: selectedTag }
    ),
    [catalogs, tags, selectedTag, gstPercents, saleRecordPercents, previousSalePercents]
  )
  const previousSaleRows = useMemo(() => {
    const tagPercents = previousSalePercents[selectedTag] ?? {}
    const tagMargins = previousMarginPercents[selectedTag] ?? {}
    return previousStockBaseRows.map((row) => {
      const drafted = Number(previousSalePercentDrafts[row.gstKey])
      const salePercent = Number.isFinite(drafted) && drafted > 0
        ? drafted
        : Number(tagPercents[row.gstKey]) || 0
      const maxMargin = maxIntegerMarginPercent(row.mrpValue, row.includingGst)
      const draftedMargin = Number(previousMarginDrafts[row.gstKey])
      const marginSource = Number.isFinite(draftedMargin)
        ? draftedMargin
        : Number(tagMargins[row.gstKey]) || 0
      const marginPercent = clampIntegerMargin(marginSource, maxMargin)
      const profitAmount = profitableAmount(row.includingGst, marginPercent)
      return {
        ...row,
        taxable: row.includingGst,
        saleValue: row.mrpValue,
        salePercent,
        saleAmount: saleAmountFromMrp(profitAmount, salePercent),
        maxMargin,
        marginPercent,
        profitAmount,
        earnedProfit: earnedProfitAmount(row.includingGst, marginPercent, salePercent),
      }
    })
  }, [previousStockBaseRows, previousSalePercents, previousMarginPercents, selectedTag, previousSalePercentDrafts, previousMarginDrafts])
  const previousIncludingTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.includingGst, 0),
    [previousSaleRows]
  )
  const previousGstTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.gstAmount, 0),
    [previousSaleRows]
  )
  const previousMrpTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.mrpValue, 0),
    [previousSaleRows]
  )
  const previousProfitTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.profitAmount, 0),
    [previousSaleRows]
  )
  const previousSaleAmountTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.saleAmount, 0),
    [previousSaleRows]
  )
  const previousEarnedTotal = useMemo(
    () => previousSaleRows.reduce((sum, row) => sum + row.earnedProfit, 0),
    [previousSaleRows]
  )
  const finalOrderRows = useMemo(() => {
    const map = new Map<string, {
      gstKey: string
      label: string
      gstPercent: number | null
      saleAmount: number
      earnedProfit: number
    }>()
    const add = (
      gstKey: string,
      label: string,
      gstPercent: number | null,
      saleAmount: number,
      earnedProfit: number
    ) => {
      const current = map.get(gstKey)
      if (!current) {
        map.set(gstKey, { gstKey, label, gstPercent, saleAmount, earnedProfit })
        return
      }
      current.saleAmount = roundMoney(current.saleAmount + saleAmount)
      current.earnedProfit = roundMoney(current.earnedProfit + earnedProfit)
    }
    previousSaleRows.forEach((row) => {
      add(row.gstKey, row.label, row.gstPercent, row.saleAmount, row.earnedProfit)
    })
    saleRecordRows.forEach((row) => {
      if (row.taxable <= 0 && row.items <= 0) return
      add(row.gstKey, row.label, row.gstPercent, row.saleAmount, row.earnedProfit)
    })
    return [...map.values()].sort((a, b) => (a.gstPercent ?? 999) - (b.gstPercent ?? 999))
  }, [previousSaleRows, saleRecordRows])
  const finalSaleTotal = useMemo(
    () => finalOrderRows.reduce((sum, row) => sum + row.saleAmount, 0),
    [finalOrderRows]
  )
  const finalEarnedTotal = useMemo(
    () => finalOrderRows.reduce((sum, row) => sum + row.earnedProfit, 0),
    [finalOrderRows]
  )

  useEffect(() => {
    const tagPercents = saleRecordPercents[selectedTag] ?? {}
    const next: Record<string, string> = {}
    gstRows.forEach((row) => {
      const n = Number(tagPercents[row.gstKey]) || 0
      next[row.gstKey] = n ? String(n) : ""
    })
    setSalePercentDrafts(next)
  }, [selectedTag, saleRecordPercents, gstRows])

  useEffect(() => {
    const tagMargins = marginPercents[selectedTag] ?? {}
    const next: Record<string, string> = {}
    gstRows.forEach((row) => {
      const maxMargin = maxIntegerMarginPercent(row.saleValue, row.taxable)
      const saved = tagMargins[row.gstKey]
      if (saved == null || saved === "") {
        next[row.gstKey] = ""
      } else {
        next[row.gstKey] = String(clampIntegerMargin(Number(saved), maxMargin))
      }
    })
    setMarginDrafts(next)
  }, [selectedTag, marginPercents, gstRows])

  useEffect(() => {
    const tagPercents = previousSalePercents[selectedTag] ?? {}
    const next: Record<string, string> = {}
    previousStockBaseRows.forEach((row) => {
      const n = Number(tagPercents[row.gstKey]) || 0
      next[row.gstKey] = n ? String(n) : ""
    })
    setPreviousSalePercentDrafts(next)
  }, [selectedTag, previousSalePercents, previousStockBaseRows])

  useEffect(() => {
    const tagMargins = previousMarginPercents[selectedTag] ?? {}
    const next: Record<string, string> = {}
    previousStockBaseRows.forEach((row) => {
      const maxMargin = maxIntegerMarginPercent(row.mrpValue, row.includingGst)
      const saved = tagMargins[row.gstKey]
      if (saved == null || saved === "") {
        next[row.gstKey] = ""
      } else {
        next[row.gstKey] = String(clampIntegerMargin(Number(saved), maxMargin))
      }
    })
    setPreviousMarginDrafts(next)
  }, [selectedTag, previousMarginPercents, previousStockBaseRows])
  const itemCount = showGstWise
    ? gstReport.lines.length
    : groupRows.reduce((sum, row) => sum + row.items, 0)

  if (catalogs.length === 0) return null

  const tagLabel = selectedTag === ALL_ORDER_TAGS ? "all order tags" : selectedTag
  const gstLabelText = gstFilterLabel(selectedGst)
  const filterLabel = `${tagLabel} · ${gstLabelText}`

  const exportReport = async (kind: "summary" | "full" | "record", fullDetail?: "cards" | "products") => {
    setExporting(kind)
    try {
      if (kind === "summary") {
        await downloadGstWiseSummaryReport(catalogs, selectedTag, gstPercents)
      } else if (kind === "record") {
        await downloadGstSaleRecordReport(
          catalogs,
          selectedTag,
          gstPercents,
          saleRecordPercents,
          marginPercents,
          previousSalePercents,
          previousMarginPercents
        )
      } else {
        await downloadGstWiseSaleReport(catalogs, selectedTag, gstPercents, fullDetail ?? "products")
      }
    } finally {
      setExporting(null)
    }
  }

  const commitSalePercent = (gstKey: string, raw: string) => {
    const n = Number(raw)
    const percent = Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
    const next: GstSaleRecordPercents = {
      ...saleRecordPercents,
      [selectedTag]: {
        ...(saleRecordPercents[selectedTag] ?? {}),
      },
    }
    if (percent > 0) {
      next[selectedTag][gstKey] = percent
    } else {
      delete next[selectedTag][gstKey]
      if (Object.keys(next[selectedTag]).length === 0) delete next[selectedTag]
    }
    void onSaveSaleRecordPercents?.(next)
  }

  const commitMarginPercent = (gstKey: string, raw: string, maxMargin: number) => {
    const trimmed = raw.trim()
    const next: GstSaleRecordPercents = {
      ...marginPercents,
      [selectedTag]: {
        ...(marginPercents[selectedTag] ?? {}),
      },
    }
    if (trimmed === "") {
      setMarginDrafts((prev) => ({ ...prev, [gstKey]: "" }))
      delete next[selectedTag][gstKey]
      if (Object.keys(next[selectedTag]).length === 0) delete next[selectedTag]
    } else {
      const percent = clampIntegerMargin(Number(trimmed), maxMargin)
      setMarginDrafts((prev) => ({ ...prev, [gstKey]: String(percent) }))
      next[selectedTag][gstKey] = percent
    }
    void onSaveMarginPercents?.(next)
  }

  const commitPreviousSalePercent = (gstKey: string, raw: string) => {
    const n = Number(raw)
    const percent = Number.isFinite(n) && n > 0 ? Math.round(n * 100) / 100 : 0
    const next: GstSaleRecordPercents = {
      ...previousSalePercents,
      [selectedTag]: {
        ...(previousSalePercents[selectedTag] ?? {}),
      },
    }
    if (percent > 0) {
      next[selectedTag][gstKey] = percent
    } else {
      delete next[selectedTag][gstKey]
      if (Object.keys(next[selectedTag]).length === 0) delete next[selectedTag]
    }
    void onSavePreviousSalePercents?.(next)
  }

  const commitPreviousMarginPercent = (gstKey: string, raw: string, maxMargin: number) => {
    const trimmed = raw.trim()
    const next: GstSaleRecordPercents = {
      ...previousMarginPercents,
      [selectedTag]: {
        ...(previousMarginPercents[selectedTag] ?? {}),
      },
    }
    if (trimmed === "") {
      setPreviousMarginDrafts((prev) => ({ ...prev, [gstKey]: "" }))
      delete next[selectedTag][gstKey]
      if (Object.keys(next[selectedTag]).length === 0) delete next[selectedTag]
    } else {
      const percent = clampIntegerMargin(Number(trimmed), maxMargin)
      setPreviousMarginDrafts((prev) => ({ ...prev, [gstKey]: String(percent) }))
      next[selectedTag][gstKey] = percent
    }
    void onSavePreviousMarginPercents?.(next)
  }

  return (
    <div className="space-y-6">
    <Card className="border-teal-100 shadow-md">
      <CardHeader className="gap-4 sm:flex-row sm:items-start sm:justify-between space-y-0">
        <div className="min-w-0 space-y-1">
          <CardTitle className="flex items-center gap-2 text-lg">
            {showGstWise ? <Percent className="h-5 w-5 text-teal-600" /> : <BarChart3 className="h-5 w-5 text-teal-600" />}
            {showGstWise ? "GST-wise purchase" : "Purchase by catalog group"}
          </CardTitle>
          <CardDescription>
            {showGstWise
              ? "All GST selected — totals by GST slab. Including GST is qty × rate; Taxable is Including GST minus GST amount."
              : "Filtered by GST %. Total purchase is price × MOQ (GST not included)."}
          </CardDescription>
        </div>
        <div className="flex w-full shrink-0 flex-col gap-3 sm:w-auto sm:flex-row sm:items-end">
          <div className="w-full space-y-1.5 sm:w-[200px]">
            <Label htmlFor="gst-order-tag-chart" className="text-xs font-bold uppercase tracking-wider text-slate-500">
              Order tag
            </Label>
            <Select value={selectedTag} onValueChange={setSelectedTag}>
              <SelectTrigger id="gst-order-tag-chart" className="bg-white">
                <SelectValue placeholder="Select order tag" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_ORDER_TAGS}>All order tags</SelectItem>
                {tags.map((tag) => (
                  <SelectItem key={tag} value={tag}>
                    {tag}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="w-full space-y-1.5 sm:w-[160px]">
            <Label htmlFor="gst-percent-chart" className="text-xs font-bold uppercase tracking-wider text-slate-500">
              GST %
            </Label>
            <Select value={selectedGst} onValueChange={setSelectedGst}>
              <SelectTrigger id="gst-percent-chart" className="bg-white">
                <SelectValue placeholder="Select GST" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL_GST_FILTER}>All GST</SelectItem>
                {gstOptions.map((gst) => (
                  <SelectItem key={gst} value={gst}>
                    {gstFilterLabel(gst)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <Button
            variant="outline"
            className="gap-2 border-teal-200 text-teal-800 hover:bg-teal-50"
            disabled={exporting != null || gstReport.lines.length === 0}
            onClick={() => void exportReport("summary")}
          >
            {exporting === "summary" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            GST Summary
          </Button>
          <Button
            variant="outline"
            className="gap-2"
            disabled={exporting != null || gstReport.lines.length === 0}
            onClick={() => setFullReportOpen(true)}
          >
            {exporting === "full" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            Full Report
          </Button>
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
          <div className="rounded-xl border border-teal-100 bg-teal-50/60 px-4 py-3">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-teal-700">
              <IndianRupee className="h-3.5 w-3.5" />
              {showGstWise ? "Including GST" : "Total purchase"}
            </p>
            <p className="mt-1 text-2xl font-black tabular-nums text-teal-900">{formatInr(grandTotal)}</p>
            <p className="text-xs text-teal-700/80">{filterLabel}</p>
          </div>
          {showGstWise ? (
            <>
              <div className="rounded-xl border border-teal-100 bg-white px-4 py-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-teal-800">Taxable</p>
                <p className="mt-1 text-2xl font-black tabular-nums text-teal-900">{formatInr(exclusiveTaxableTotal)}</p>
                <p className="text-xs text-teal-700/80">Including GST − GST amt</p>
              </div>
              <div className="rounded-xl border border-amber-100 bg-amber-50/60 px-4 py-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-amber-700">GST amount</p>
                <p className="mt-1 text-2xl font-black tabular-nums text-amber-900">{formatInr(gstAmountTotal)}</p>
                <p className="text-xs text-amber-700/80">On including GST</p>
              </div>
              <div className="rounded-xl border border-sky-100 bg-sky-50/60 px-4 py-3">
                <p className="text-[10px] font-bold uppercase tracking-wider text-sky-700">MRP</p>
                <p className="mt-1 text-2xl font-black tabular-nums text-sky-900">{formatInr(saleTotal)}</p>
                <p className="text-xs text-sky-700/80">Qty × sale price</p>
              </div>
            </>
          ) : null}
          <div className="rounded-xl border border-slate-100 bg-slate-50 px-4 py-3">
            <p className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-slate-500">
              {showGstWise ? <Percent className="h-3.5 w-3.5" /> : <Package className="h-3.5 w-3.5" />}
              {showGstWise ? "GST slabs" : "Catalog groups"}
            </p>
            <p className="mt-1 text-2xl font-black tabular-nums text-slate-800">{rows.length}</p>
            <p className="text-xs text-slate-500">{itemCount} product{itemCount === 1 ? "" : "s"}</p>
          </div>
        </div>

        {showGstWise ? (
          gstRows.every((row) => row.items === 0) ? (
            <div className="flex h-[240px] items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-sm text-slate-400">
              No purchase for {filterLabel}.
            </div>
          ) : (
            <div className="space-y-4">
              <div className="h-[300px]">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={gstRows} margin={{ top: 8, right: 8, left: 4, bottom: 8 }}>
                    <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                    <XAxis
                      dataKey="label"
                      interval={0}
                      axisLine={false}
                      tickLine={false}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 12 }}
                    />
                    <YAxis
                      axisLine={false}
                      tickLine={false}
                      width={64}
                      tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                      tickFormatter={formatAxisInr}
                    />
                    <Tooltip
                      cursor={{ fill: "rgba(15, 118, 110, 0.06)" }}
                      content={({ active, payload }) => {
                        if (!active || !payload?.length) return null
                        const row = payload[0].payload as (typeof gstRows)[number]
                        const exclusive = roundMoney(row.taxable - row.gstAmount)
                        return (
                          <div className="rounded-lg border bg-white p-3 shadow-lg">
                            <p className="text-sm font-semibold text-slate-800">GST {row.label}</p>
                            <p className="text-lg font-black text-teal-800">{formatInr(row.taxable)}</p>
                            <p className="text-xs text-slate-500">Including GST</p>
                            <p className="text-xs text-slate-500">Taxable {formatInr(exclusive)}</p>
                            <p className="text-xs text-slate-500">GST amt {formatInr(row.gstAmount)}</p>
                            <p className="text-xs text-slate-500">MRP Sale {formatInr(row.saleValue)}</p>
                            <p className="text-xs text-slate-400">{row.items} products · {tagLabel}</p>
                          </div>
                        )
                      }}
                    />
                    <Bar dataKey="taxable" radius={[6, 6, 0, 0]} maxBarSize={56}>
                      {gstRows.map((row, index) => (
                        <Cell key={row.gstKey} fill={chartFillAt(index)} />
                      ))}
                    </Bar>
                  </BarChart>
                </ResponsiveContainer>
              </div>
              <div className="overflow-x-auto rounded-xl border border-slate-100">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-3 py-2">GST</th>
                      <th className="px-3 py-2 text-right">Including GST</th>
                      <th className="px-3 py-2 text-right">Taxable</th>
                      <th className="px-3 py-2 text-right">GST Amt</th>
                      <th className="px-3 py-2 text-right">MRP Sale</th>
                    </tr>
                  </thead>
                  <tbody>
                    {gstRows.map((row, index) => (
                      <tr key={row.gstKey} className="border-t border-slate-100">
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2 font-medium text-slate-800">
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: chartFillAt(index) }} />
                            {row.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">
                          {formatInr(row.taxable)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-teal-800">
                          {formatInr(roundMoney(row.taxable - row.gstAmount))}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                          {formatInr(row.gstAmount)}
                        </td>
                        <td className="px-3 py-2 text-right tabular-nums text-sky-800">
                          {formatInr(row.saleValue)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-slate-200 bg-teal-50/70">
                      <td className="px-3 py-2 font-bold text-teal-900">Total</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums text-teal-900">{formatInr(grandTotal)}</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums text-teal-900">{formatInr(exclusiveTaxableTotal)}</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums text-teal-900">{formatInr(gstAmountTotal)}</td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums text-teal-900">{formatInr(saleTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>
          )
        ) : groupRows.length === 0 ? (
          <div className="flex h-[240px] items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-sm text-slate-400">
            No purchase for {filterLabel}.
          </div>
        ) : (
          <div className="grid gap-4 lg:grid-cols-5">
            <div className="h-[300px] lg:col-span-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={groupRows} margin={{ top: 8, right: 8, left: 4, bottom: 48 }}>
                  <CartesianGrid strokeDasharray="3 3" className="stroke-border" vertical={false} />
                  <XAxis
                    dataKey="name"
                    interval={0}
                    angle={-28}
                    textAnchor="end"
                    height={70}
                    axisLine={false}
                    tickLine={false}
                    tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                  />
                  <YAxis
                    axisLine={false}
                    tickLine={false}
                    width={64}
                    tick={{ fill: "var(--muted-foreground)", fontSize: 11 }}
                    tickFormatter={formatAxisInr}
                  />
                  <Tooltip
                    cursor={{ fill: "rgba(15, 118, 110, 0.06)" }}
                    content={({ active, payload }) => {
                      if (!active || !payload?.length) return null
                      const row = payload[0].payload as (typeof groupRows)[number]
                      return (
                        <div className="rounded-lg border bg-white p-3 shadow-lg">
                          <p className="text-sm font-semibold text-slate-800">{row.name}</p>
                          <p className="text-lg font-black text-teal-800">{formatInr(row.total)}</p>
                          <p className="text-xs text-slate-500">
                            {row.items} product{row.items === 1 ? "" : "s"} · {filterLabel}
                          </p>
                        </div>
                      )
                    }}
                  />
                  <Bar dataKey="total" radius={[6, 6, 0, 0]} maxBarSize={56}>
                    {groupRows.map((row) => (
                      <Cell key={row.id} fill={row.color} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </div>
            <div className="max-h-[300px] overflow-y-auto rounded-xl border border-slate-100 lg:col-span-2">
              <table className="w-full text-left text-sm">
                <thead className="sticky top-0 bg-slate-50">
                  <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    <th className="px-3 py-2">Catalog group</th>
                    <th className="px-3 py-2 text-right">Purchase</th>
                  </tr>
                </thead>
                <tbody>
                  {groupRows.map((row) => (
                    <tr key={row.id} className="border-t border-slate-100">
                      <td className="px-3 py-2">
                        <span className="flex items-center gap-2 font-medium text-slate-800">
                          <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: row.color }} />
                          <span className="truncate">{row.name}</span>
                        </span>
                      </td>
                      <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">
                        {formatInr(row.total)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </CardContent>
    </Card>

    <Card className="border-emerald-100 shadow-md">
      <CardHeader className="space-y-1">
        <CardTitle className="flex items-center gap-2 text-lg">
          <Package className="h-5 w-5 text-emerald-600" />
          Available stock
        </CardTitle>
        <CardDescription>
          Remaining stock after GST sale for every order tag. Each month first sells previous stock, then keeps 100 minus its Sale %. A month with no Sale % still counts as unsold.
        </CardDescription>
      </CardHeader>
      <CardContent>
        {stockRows.length === 0 ? (
          <div className="flex h-24 items-center justify-center text-sm text-slate-400">
            No remaining stock.
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-slate-100">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50">
                <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <th className="px-3 py-2">GST</th>
                  <th className="px-3 py-2 text-right">Remaining %</th>
                  <th className="px-3 py-2 text-right">GST Purchase</th>
                  <th className="px-3 py-2 text-right">Taxable</th>
                  <th className="px-3 py-2 text-right">GST Amt</th>
                  <th className="px-3 py-2 text-right">MRP</th>
                </tr>
              </thead>
              <tbody>
                {stockRows.map((row, index) => (
                  <tr key={row.gstKey} className="border-t border-slate-100">
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-2 font-medium text-slate-800">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: chartFillAt(index) }} />
                        {row.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-800">{row.remainingPercent}%</td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">{formatInr(row.includingGst)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-teal-800">{formatInr(row.taxable)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">{formatInr(row.gstAmount)}</td>
                    <td className="px-3 py-2 text-right tabular-nums text-sky-800">{formatInr(row.mrpValue)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t border-slate-200 bg-emerald-50/70">
                  <td className="px-3 py-2 font-bold text-emerald-900">Total</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-900"></td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-900">{formatInr(stockIncludingTotal)}</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-900">{formatInr(stockTaxableTotal)}</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-900">{formatInr(stockGstTotal)}</td>
                  <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-900">{formatInr(stockMrpTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </CardContent>
    </Card>

    {showGstWise && !gstRows.every((row) => row.items === 0) ? (
      <Card className="border-sky-100 shadow-md">
        <CardHeader className="gap-4 sm:flex-row sm:items-start sm:justify-between space-y-0">
          <div className="min-w-0 space-y-1">
            <CardTitle className="flex items-center gap-2 text-lg">
              <Percent className="h-5 w-5 text-sky-600" />
              GST Sale record
            </CardTitle>
            <CardDescription>
              Previous stock and Current purchase use the same columns. Enter Margin % and Sale % on each. Final order adds only MRP Sale and Earned Profit.
            </CardDescription>
          </div>
          <Button
            variant="outline"
            className="gap-2 border-sky-200 text-sky-800 hover:bg-sky-50"
            disabled={exporting != null}
            onClick={() => void exportReport("record")}
          >
            {exporting === "record" ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Download className="h-3.5 w-3.5" />}
            GST Sale PDF
          </Button>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="space-y-2">
            <div>
              <p className="text-sm font-bold text-slate-800">Previous stock</p>
              <p className="text-xs text-slate-500">
                Leftover from order tags before {tagLabel}. Enter Margin % and Sale % the same way as current purchase.
              </p>
            </div>
            {previousSaleRows.length === 0 ? (
              <div className="flex h-20 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-sm text-slate-400">
                No previous stock.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-100">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-3 py-2">GST</th>
                      <th className="px-3 py-2 text-right">GST Purchase</th>
                      <th className="px-3 py-2 text-right">GST Amt</th>
                      <th className="px-3 py-2 text-right">MRP Value</th>
                      <th className="px-3 py-2 text-right">MRP Profit %</th>
                      <th className="px-3 py-2 text-right">Margin %</th>
                      <th className="px-3 py-2 text-right">Profitable Amount</th>
                      <th className="px-3 py-2 text-right">Sale %</th>
                      <th className="px-3 py-2 text-right">MRP Sale</th>
                      <th className="px-3 py-2 text-right">Earned Profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {previousSaleRows.map((row, index) => (
                      <tr key={row.gstKey} className="border-t border-slate-100">
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2 font-medium text-slate-800">
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: chartFillAt(index) }} />
                            {row.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">{formatInr(row.includingGst)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-600">{formatInr(row.gstAmount)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-sky-800">{formatInr(row.mrpValue)}</td>
                        <td className="px-3 py-2 text-right tabular-nums text-slate-700">{formatProfitPercent(row.mrpValue, row.includingGst)}</td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            min={0}
                            max={row.maxMargin}
                            step={1}
                            inputMode="numeric"
                            disabled={row.maxMargin < 1}
                            title={row.maxMargin < 1 ? "No MRP profit on this slab" : `Maximum ${row.maxMargin}%`}
                            className="ml-auto h-8 w-20 text-right"
                            placeholder="0"
                            value={previousMarginDrafts[row.gstKey] ?? ""}
                            onChange={(e) => {
                              const digits = e.target.value.replace(/[^\d]/g, "")
                              const next = digits === ""
                                ? ""
                                : String(Math.min(row.maxMargin, Number(digits)))
                              setPreviousMarginDrafts((prev) => ({ ...prev, [row.gstKey]: next }))
                            }}
                            onBlur={(e) => commitPreviousMarginPercent(row.gstKey, e.target.value, row.maxMargin)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.currentTarget.blur()
                            }}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-800">{formatInr(row.profitAmount)}</td>
                        <td className="px-3 py-2 text-right">
                          <Input
                            type="number"
                            min={0}
                            max={100}
                            step="0.01"
                            className="ml-auto h-8 w-20 text-right"
                            placeholder="0"
                            value={previousSalePercentDrafts[row.gstKey] ?? ""}
                            onChange={(e) =>
                              setPreviousSalePercentDrafts((prev) => ({ ...prev, [row.gstKey]: e.target.value }))
                            }
                            onBlur={(e) => commitPreviousSalePercent(row.gstKey, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") e.currentTarget.blur()
                            }}
                          />
                        </td>
                        <td className="px-3 py-2 text-right font-black tabular-nums text-teal-800">{formatInr(row.saleAmount)}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-amber-800">{formatInr(row.earnedProfit)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                      <td className="px-3 py-2">Total</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatInr(previousIncludingTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatInr(previousGstTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatInr(previousMrpTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums">{formatProfitPercent(previousMrpTotal, previousIncludingTotal)}</td>
                      <td className="px-3 py-2" />
                      <td className="px-3 py-2 text-right tabular-nums text-emerald-800">{formatInr(previousProfitTotal)}</td>
                      <td className="px-3 py-2" />
                      <td className="px-3 py-2 text-right tabular-nums text-teal-800">{formatInr(previousSaleAmountTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-amber-800">{formatInr(previousEarnedTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div>
              <p className="text-sm font-bold text-slate-800">Current purchase</p>
              <p className="text-xs text-slate-500">
                Same GST summary as above. Enter Sale % — MRP Sale is that percent of Profitable Amount. Earned Profit is the margin on that sold share.
              </p>
            </div>
          <div className="overflow-x-auto rounded-xl border border-slate-100">
            <table className="w-full text-left text-sm">
              <thead className="bg-slate-50">
                <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                  <th className="px-3 py-2">GST</th>
                  <th className="px-3 py-2 text-right">GST Purchase</th>
                  <th className="px-3 py-2 text-right">GST Amt</th>
                  <th className="px-3 py-2 text-right">MRP Value</th>
                  <th className="px-3 py-2 text-right">MRP Profit %</th>
                  <th className="px-3 py-2 text-right">Margin %</th>
                  <th className="px-3 py-2 text-right">Profitable Amount</th>
                  <th className="px-3 py-2 text-right">Sale %</th>
                  <th className="px-3 py-2 text-right">MRP Sale</th>
                  <th className="px-3 py-2 text-right">Earned Profit</th>
                </tr>
              </thead>
              <tbody>
                {saleRecordRows.map((row, index) => (
                  <tr key={row.gstKey} className="border-t border-slate-100">
                    <td className="px-3 py-2">
                      <span className="flex items-center gap-2 font-medium text-slate-800">
                        <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: chartFillAt(index) }} />
                        {row.label}
                      </span>
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-slate-900">
                      {formatInr(row.taxable)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-600">
                      {formatInr(row.gstAmount)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-sky-800">
                      {formatInr(row.saleValue)}
                    </td>
                    <td className="px-3 py-2 text-right tabular-nums text-slate-700">
                      {formatProfitPercent(row.saleValue, row.taxable)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Input
                        type="number"
                        min={0}
                        max={row.maxMargin}
                        step={1}
                        inputMode="numeric"
                        disabled={row.maxMargin < 1}
                        title={row.maxMargin < 1 ? "No MRP profit on this slab" : `Maximum ${row.maxMargin}%`}
                        className="ml-auto h-8 w-20 text-right"
                        placeholder="0"
                        value={marginDrafts[row.gstKey] ?? ""}
                        onChange={(e) => {
                          const digits = e.target.value.replace(/[^\d]/g, "")
                          const next = digits === ""
                            ? ""
                            : String(Math.min(row.maxMargin, Number(digits)))
                          setMarginDrafts((prev) => ({ ...prev, [row.gstKey]: next }))
                        }}
                        onBlur={(e) => commitMarginPercent(row.gstKey, e.target.value, row.maxMargin)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur()
                        }}
                      />
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-emerald-800">
                      {formatInr(row.profitAmount)}
                    </td>
                    <td className="px-3 py-2 text-right">
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        step="0.01"
                        className="ml-auto h-8 w-20 text-right"
                        placeholder="0"
                        value={salePercentDrafts[row.gstKey] ?? ""}
                        onChange={(e) =>
                          setSalePercentDrafts((prev) => ({ ...prev, [row.gstKey]: e.target.value }))
                        }
                        onBlur={(e) => commitSalePercent(row.gstKey, e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") e.currentTarget.blur()
                        }}
                      />
                    </td>
                    <td className="px-3 py-2 text-right font-black tabular-nums text-teal-800">
                      {formatInr(row.saleAmount)}
                    </td>
                    <td className="px-3 py-2 text-right font-bold tabular-nums text-amber-800">
                      {formatInr(row.earnedProfit)}
                    </td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                  <td className="px-3 py-2">Total</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatInr(grandTotal)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatInr(gstAmountTotal)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatInr(saleTotal)}</td>
                  <td className="px-3 py-2 text-right tabular-nums">{formatProfitPercent(saleTotal, grandTotal)}</td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2 text-right tabular-nums text-emerald-800">{formatInr(profitableAmountTotal)}</td>
                  <td className="px-3 py-2" />
                  <td className="px-3 py-2 text-right tabular-nums text-teal-800">{formatInr(saleRecordAmountTotal)}</td>
                  <td className="px-3 py-2 text-right tabular-nums text-amber-800">{formatInr(earnedProfitTotal)}</td>
                </tr>
              </tfoot>
            </table>
          </div>
          </div>

          <div className="space-y-2">
            <div>
              <p className="text-sm font-bold text-slate-800">Final order</p>
              <p className="text-xs text-slate-500">
                MRP Sale and Earned Profit from previous stock plus current purchase for {tagLabel}.
              </p>
            </div>
            {finalOrderRows.length === 0 ? (
              <div className="flex h-20 items-center justify-center rounded-xl border border-dashed border-slate-200 bg-slate-50/60 text-sm text-slate-400">
                No final order.
              </div>
            ) : (
              <div className="overflow-x-auto rounded-xl border border-slate-100">
                <table className="w-full text-left text-sm">
                  <thead className="bg-slate-50">
                    <tr className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                      <th className="px-3 py-2">GST</th>
                      <th className="px-3 py-2 text-right">MRP Sale</th>
                      <th className="px-3 py-2 text-right">Earned Profit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {finalOrderRows.map((row, index) => (
                      <tr key={row.gstKey} className="border-t border-slate-100">
                        <td className="px-3 py-2">
                          <span className="flex items-center gap-2 font-medium text-slate-800">
                            <span className="h-2.5 w-2.5 shrink-0 rounded-full" style={{ backgroundColor: chartFillAt(index) }} />
                            {row.label}
                          </span>
                        </td>
                        <td className="px-3 py-2 text-right font-black tabular-nums text-teal-800">{formatInr(row.saleAmount)}</td>
                        <td className="px-3 py-2 text-right font-bold tabular-nums text-amber-800">{formatInr(row.earnedProfit)}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t-2 border-slate-200 bg-slate-50 font-bold">
                      <td className="px-3 py-2">Total</td>
                      <td className="px-3 py-2 text-right tabular-nums text-teal-800">{formatInr(finalSaleTotal)}</td>
                      <td className="px-3 py-2 text-right tabular-nums text-amber-800">{formatInr(finalEarnedTotal)}</td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            )}
          </div>
        </CardContent>
      </Card>
    ) : null}

    <Dialog open={fullReportOpen} onOpenChange={setFullReportOpen}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Full Report</DialogTitle>
          <DialogDescription>
            GST slab totals are in both PDFs. Pick the detail a CA should see after that summary.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-3 sm:grid-cols-2">
          <button
            type="button"
            className="rounded-xl border border-teal-200 bg-teal-50/50 p-4 text-left transition-colors hover:border-teal-400 hover:bg-teal-50"
            onClick={() => {
              setFullReportOpen(false)
              void exportReport("full", "cards")
            }}
          >
            <p className="flex items-center gap-2 text-sm font-bold text-teal-900">
              <Package className="h-4 w-4" />
              Card wise
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Each catalog group with GST %, Including GST, Taxable, GST Amt, MRP Sale, and Balance. No product list.
            </p>
          </button>
          <button
            type="button"
            className="rounded-xl border border-slate-200 bg-white p-4 text-left transition-colors hover:border-slate-400 hover:bg-slate-50"
            onClick={() => {
              setFullReportOpen(false)
              void exportReport("full", "products")
            }}
          >
            <p className="flex items-center gap-2 text-sm font-bold text-slate-900">
              <Download className="h-4 w-4" />
              Full product list
            </p>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              Every product line after the GST summary — name, catalog, qty, rate, and amounts.
            </p>
          </button>
        </div>
      </DialogContent>
    </Dialog>
    </div>
  )
}
