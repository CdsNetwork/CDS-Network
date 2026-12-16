/**
 * Monthly counts (Ashley and Sarah, CDS, 2026-11-18 and 2026-12-16): how many filters each shop
 * did per month, for CDS's bookkeeping. One number per shop and month ("Filter qty"):
 *
 *   1. A job counts in the month it was invoiced: work_order_internal.invoiced_at, as a
 *      Pacific date (CDS works from California).
 *   2. One per filter: each DPF, DOC, SCR, EGR cooler, CAC cooler and One Box cleaning line,
 *      by its quantity (a DPF and a DOC on one order = 2). Oil or fuel soaked cleanings
 *      replace the regular cleaning line, so they count too.
 *   3. Filter sales count by quantity: a line whose QuickBooks item (the customer's own, else
 *      the one for all customers) has the income account "Filter Sales". CDS keeps its filter
 *      items on that account, so gaskets, clamps and kits never count, and a new filter item
 *      counts once the hourly catalog sync has read its account.
 *   4. Failed filters (SVC-FAILED, SVC-EGR-FAIL: the failed filter fee replaces the cleaning
 *      line) and cancelled orders do not count; nor do orders the shop declined.
 *   5. Cleanings and sales are one number; no dollar amounts.
 *
 * The lines come from public.filter_count_lines (20261216000000_monthly_filter_counts.sql),
 * which gives CDS every shop and a shop only its own orders. Safe on server and client.
 */
import { pacificToday } from "@/lib/dates";

/** One order line as public.filter_count_lines returns it. */
export type CountLine = {
  work_order_id: string;
  affiliate_id: string;
  status: string;
  invoiced_at: string | null;
  /** The item's SKU (a customer's own item gives the regular item's SKU). */
  sku: string;
  qty: number | string;
  /** Income account of the line's QuickBooks item, null when unknown. */
  income_account: string | null;
};

export type MonthlyCount = { affiliate_id: string; month: string; qty: number };

/** Cleaning items, one filter each: DPF, DOC, SCR, EGR cooler, CAC cooler, One Box. */
export const CLEANING_SKUS = new Set([
  "SVC-DPF",
  "SVC-DOC",
  "SVC-SCR",
  "SVC-EGR",
  "SVC-CAC",
  "SVC-1BOX-BAKE",
  "SVC-1BOX-BLAST",
  "SVC-DPF-OIL",
  "SVC-DOCSCR-OIL",
  "SVC-EGR-OIL",
]);

export const FILTER_SALES_ACCOUNT = "Filter Sales";

const NOT_COUNTED_STATUSES = new Set(["cancelled", "rejected_by_affiliate"]);

const norm = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

/** Whether the line is a filter: a filter cleaning, or a sale of an item on Filter Sales. */
export function isCountedLine(line: Pick<CountLine, "sku" | "income_account">): boolean {
  return CLEANING_SKUS.has(norm(line.sku)) || norm(line.income_account) === norm(FILTER_SALES_ACCOUNT);
}

/** The Pacific month ("YYYY-MM") of an invoice time. */
export function invoicedMonth(invoicedAt: string): string {
  return pacificToday(new Date(invoicedAt)).slice(0, 7);
}

/** The month before the month of `today` (a Pacific "YYYY-MM-DD" date). */
export function lastMonth(today: string): string {
  const [y, m] = today.split("-").map(Number);
  const index = y * 12 + (m - 1) - 1;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * Filter qty per shop and month (only shops and months with filters), sorted by shop id then
 * month. `affiliateId`: only that shop's rows.
 */
export function monthlyFilterCounts(lines: CountLine[], opts: { affiliateId?: string } = {}): MonthlyCount[] {
  const totals = new Map<string, MonthlyCount>();
  for (const l of lines) {
    if (opts.affiliateId !== undefined && l.affiliate_id !== opts.affiliateId) continue;
    if (!l.invoiced_at || NOT_COUNTED_STATUSES.has(l.status) || !isCountedLine(l)) continue;
    const qty = Number(l.qty);
    if (!Number.isFinite(qty) || qty <= 0) continue;
    const month = invoicedMonth(l.invoiced_at);
    const key = `${l.affiliate_id} ${month}`;
    const row = totals.get(key) ?? { affiliate_id: l.affiliate_id, month, qty: 0 };
    row.qty = Math.round((row.qty + qty) * 100) / 100;
    totals.set(key, row);
  }
  return [...totals.values()].sort((a, b) => a.affiliate_id.localeCompare(b.affiliate_id) || a.month.localeCompare(b.month));
}
