import Link from "next/link";
import { monthLabel, monthRange, parseMonth, shiftMonth } from "@/components/shop/calendar";
import { requireCds } from "@/lib/auth";
import { pacificToday } from "@/lib/dates";
import { lastMonth, monthlyFilterCounts } from "@/lib/monthly-counts";
import { loadCountLines } from "@/lib/monthly-counts-server";
import { createClient } from "@/lib/supabase/server";

type Row = { id: string; vendor: string | null; licensee: string; qty: number };

/**
 * Monthly counts (CDS, 2026-12-16): filters per shop for one month, like CDS's sheet (Vendor
 * Name, Licensee, Filter qty). Rules in src/lib/monthly-counts.ts. Opens on last month.
 */
export default async function MonthlyCountsPage({ searchParams }: PageProps<"/cds/monthly-counts">) {
  await requireCds();
  const sp = await searchParams;
  const raw = Array.isArray(sp.month) ? sp.month[0] : sp.month;
  const today = pacificToday();
  const month = parseMonth(raw, `${lastMonth(today)}-01`);
  const { first, last } = monthRange(month);

  const supabase = await createClient();
  const [lines, shopsRes, vendorsRes] = await Promise.all([
    loadCountLines(first, last),
    supabase.from("affiliates").select("id, display_name"),
    supabase.from("qbo_affiliate_vendor").select("affiliate_id, qbo_vendor_name"),
  ]);
  if (shopsRes.error) throw new Error(`Could not load the shops: ${shopsRes.error.message}`);
  if (vendorsRes.error) throw new Error(`Could not load the shop vendors: ${vendorsRes.error.message}`);
  const shopName = new Map((shopsRes.data as { id: string; display_name: string }[]).map((s) => [s.id, s.display_name]));
  const vendor = new Map((vendorsRes.data as { affiliate_id: string; qbo_vendor_name: string | null }[]).map((v) => [v.affiliate_id, v.qbo_vendor_name]));

  const rows: Row[] = monthlyFilterCounts(lines)
    .filter((c) => c.month === month)
    .map((c) => ({ id: c.affiliate_id, vendor: vendor.get(c.affiliate_id) ?? null, licensee: shopName.get(c.affiliate_id) ?? "Unknown shop", qty: c.qty }))
    .sort((a, b) => a.licensee.localeCompare(b.licensee));
  const total = Math.round(rows.reduce((s, r) => s + r.qty, 0) * 100) / 100;
  const href = (m: string) => `/cds/monthly-counts?month=${m}`;

  return (
    <>
      <div className="title">
        <h1>Monthly Counts</h1>
        <p>
          Filters per shop in the month the job was invoiced (Pacific time): one per DPF, DOC, SCR, EGR cooler, CAC cooler and One
          Box cleaned, plus filters sold (QuickBooks items on Filter Sales). Failed filters and cancelled orders are not counted.
        </p>
      </div>
      <section className="section">
        <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 8, marginBottom: 14 }}>
          <h3 style={{ margin: "0 8px 0 0" }}>{monthLabel(month)}</h3>
          <Link className="btn btn-secondary btn-small" href={href(shiftMonth(month, -1))} aria-label="Previous month">
            ← Prev
          </Link>
          <Link className="btn btn-secondary btn-small" href={href(lastMonth(today))}>
            Last month
          </Link>
          <Link className="btn btn-secondary btn-small" href={href(shiftMonth(month, 1))} aria-label="Next month">
            Next →
          </Link>
        </div>
        {rows.length === 0 ? (
          <p className="small" style={{ margin: 0 }}>
            No filters invoiced in {monthLabel(month)}.
          </p>
        ) : (
          <div className="tablewrap" style={{ boxShadow: "none" }}>
            <table>
              <thead>
                <tr>
                  <th>Vendor name</th>
                  <th>Licensee</th>
                  <th className="num">Filter qty</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>{r.vendor ?? "-"}</td>
                    <td>
                      <b>{r.licensee}</b>
                    </td>
                    <td className="num">{r.qty}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={2}>
                    <b>Total</b>
                  </td>
                  <td className="num">
                    <b>{total}</b>
                  </td>
                </tr>
              </tfoot>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
