import { money } from "@/lib/format";

/**
 * A shop's own rates (shop_rates rows with affiliate_id set and no customer) in the CDS
 * catalog. Such a rate wins over the default rate on that shop's work orders (see
 * src/lib/shop-rates.ts), so CDS sees and edits them on the item.
 */
export type ShopOwnRateRow = {
  catalog_item_id: string;
  affiliate_id: string;
  amount: string | number | null;
  effective_from: string;
};

/**
 * Per item, the row in effect per shop. Rows come oldest first, so the latest wins. A row
 * without an amount is skipped (the database skips it too). The in-house shop is left out:
 * its rate is the CDS cost, edited in its own field.
 */
export function shopOwnRatesByItem<T extends ShopOwnRateRow>(
  rows: readonly T[],
  inHouseId: string | null,
): Map<string, Map<string, T>> {
  const out = new Map<string, Map<string, T>>();
  for (const r of rows) {
    if (r.affiliate_id === inHouseId || r.amount === null) continue;
    const byShop = out.get(r.catalog_item_id) ?? new Map<string, T>();
    byShop.set(r.affiliate_id, r);
    out.set(r.catalog_item_id, byShop);
  }
  return out;
}

/** The mark in the catalog list: the shop and amount, or how many shops. */
export function shopOwnRateTag(rates: readonly { shopName: string; amount: string | number | null }[]): string | null {
  if (rates.length === 0) return null;
  if (rates.length === 1) return `Shop rate: ${rates[0].shopName} ${money(rates[0].amount)}`;
  return `${rates.length} shops' own rates`;
}

export type RateStep =
  | { op: "insert"; amount: number }
  | { op: "end"; id: string }
  | { op: "update"; id: string; amount: number }
  | { op: "delete"; id: string };

/**
 * The same history rule as public.cds_set_price: a change ends the current row today and
 * starts a new one from today; a second change on the same day replaces today's row;
 * removing (null) ends the current row, or deletes it when it started today. The new row
 * is inserted before the old one is ended, so a failure in between leaves the new rate in
 * effect (the latest start wins), never no rate.
 */
export function planRateChange(
  current: { id: string; amount: string | number | null; effective_from: string } | null,
  amount: number | null,
  today: string,
): RateStep[] {
  if (current && current.amount !== null && amount !== null && Number(current.amount) === amount) return [];
  if (!current) return amount === null ? [] : [{ op: "insert", amount }];
  if (current.effective_from === today) {
    return amount === null ? [{ op: "delete", id: current.id }] : [{ op: "update", id: current.id, amount }];
  }
  return amount === null ? [{ op: "end", id: current.id }] : [{ op: "insert", amount }, { op: "end", id: current.id }];
}
