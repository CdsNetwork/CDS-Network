import Link from "next/link";
import { monthLabel, monthRange, shiftMonth } from "@/components/shop/calendar";
import { requireShop } from "@/lib/auth";
import { pacificToday } from "@/lib/dates";
import { monthlyFilterCounts } from "@/lib/monthly-counts";
import { loadCountLines } from "@/lib/monthly-counts-server";

/**
 * Monthly counts, shop side (CDS, 2026-12-16): the shop's own filter qty per month for the last
 * 12 months, counted as CDS counts it (src/lib/monthly-counts.ts). The database gives a shop
 * only its own orders; the count is also limited to the signed-in shop here.
 */
export default async function ShopMonthlyCountsPage() {
  const profile = await requireShop();
  const today = pacificToday();
  const thisMonth = today.slice(0, 7);
  const lines = await loadCountLines(monthRange(shiftMonth(thisMonth, -11)).first, today);
  const rows = monthlyFilterCounts(lines, { affiliateId: profile.affiliate_id ?? "" }).reverse();

  return (
    <>
      <div className="title">
        <h1>Monthly counts</h1>
        <p>
          Your filters per month, counted in the month CDS invoiced the job: one per DPF, DOC, SCR, EGR cooler, CAC cooler and One Box
          cleaned, plus filters sold. Failed filters and cancelled orders are not counted.
        </p>
      </div>
      <section className="section">
        <p style={{ marginTop: 0 }}>
          <Link className="link" href="/shop">
            Job list
          </Link>
        </p>
        {rows.length === 0 ? (
          <p className="small" style={{ margin: 0 }}>
            No filters invoiced in the last 12 months.
          </p>
        ) : (
          <div className="tablewrap" style={{ boxShadow: "none" }}>
            <table>
              <thead>
                <tr>
                  <th>Month</th>
                  <th className="num">Filter qty</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.month}>
                    <td>
                      {monthLabel(r.month)}
                      {r.month === thisMonth && <span className="small"> (so far)</span>}
                    </td>
                    <td className="num">{r.qty}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
