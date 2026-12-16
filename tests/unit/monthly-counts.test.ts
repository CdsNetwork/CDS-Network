import { describe, expect, it } from "vitest";
import { invoicedMonth, isCountedLine, lastMonth, monthlyFilterCounts, type CountLine } from "@/lib/monthly-counts";

let n = 0;
const line = (over: Partial<CountLine> = {}): CountLine => ({
  work_order_id: `wo-${++n}`,
  affiliate_id: "denver",
  status: "invoiced",
  invoiced_at: "2026-11-10T18:00:00Z",
  sku: "SVC-DPF",
  qty: 1,
  income_account: null,
  ...over,
});

const qtyOf = (lines: CountLine[], affiliate = "denver", month = "2026-11") =>
  monthlyFilterCounts(lines).find((r) => r.affiliate_id === affiliate && r.month === month)?.qty ?? 0;

describe("invoicedMonth", () => {
  it("is the Pacific month of the invoice time", () => {
    expect(invoicedMonth("2026-11-10T18:00:00Z")).toBe("2026-11");
    // 2026-12-01 05:00 UTC is still November 30 in California.
    expect(invoicedMonth("2026-12-01T05:00:00Z")).toBe("2026-11");
    expect(invoicedMonth("2026-12-01T09:00:00Z")).toBe("2026-12");
  });
});

describe("lastMonth", () => {
  it("is the month before today's Pacific month", () => {
    expect(lastMonth("2026-12-16")).toBe("2026-11");
    expect(lastMonth("2027-01-03")).toBe("2026-12");
  });
});

describe("isCountedLine: one per filter", () => {
  it("counts the cleaning of each filter type CDS named", () => {
    for (const sku of ["SVC-DPF", "SVC-DOC", "SVC-SCR", "SVC-EGR", "SVC-CAC", "SVC-1BOX-BAKE", "SVC-1BOX-BLAST"]) {
      expect(isCountedLine(line({ sku })), sku).toBe(true);
    }
  });

  it("counts oil or fuel soaked cleanings (they replace the regular cleaning line)", () => {
    for (const sku of ["SVC-DPF-OIL", "SVC-DOCSCR-OIL", "SVC-EGR-OIL"]) expect(isCountedLine(line({ sku })), sku).toBe(true);
  });

  it("does not count failed filters", () => {
    expect(isCountedLine(line({ sku: "SVC-FAILED" }))).toBe(false);
    expect(isCountedLine(line({ sku: "SVC-EGR-FAIL" }))).toBe(false);
    expect(isCountedLine(line({ sku: "SVC-NOTREADY" }))).toBe(false);
  });

  it("does not count labor, tolls, shipping or other services", () => {
    for (const sku of ["SVC-LABOR", "SVC-TOLL", "SVC-SHIP", "SVC-EGR-SHIP", "CDS-CLEAN-TRUCK-CHECK-2013PLUS"]) {
      expect(isCountedLine(line({ sku })), sku).toBe(false);
    }
  });

  it("counts a sale only when its QuickBooks item's income account is Filter Sales", () => {
    expect(isCountedLine(line({ sku: "CDS-DPF-GESI0118", income_account: "Filter Sales" }))).toBe(true);
    expect(isCountedLine(line({ sku: "CDS-SCR-RECON", income_account: " filter sales " }))).toBe(true);
    // Gaskets, clamps and kits are not on Filter Sales.
    expect(isCountedLine(line({ sku: "CDS-G-1051", income_account: "Gaskets & Clamps" }))).toBe(false);
    expect(isCountedLine(line({ sku: "CDS-CL-1051", income_account: "Sales of Product Income" }))).toBe(false);
    expect(isCountedLine(line({ sku: "CDS-KIT-DD08", income_account: null }))).toBe(false);
  });
});

describe("monthlyFilterCounts", () => {
  it("a DPF and a DOC on one order are 2; a cleaning line of quantity 2 is 2", () => {
    const wo = "wo-a";
    expect(qtyOf([line({ work_order_id: wo, sku: "SVC-DPF" }), line({ work_order_id: wo, sku: "SVC-DOC" })])).toBe(2);
    expect(qtyOf([line({ sku: "SVC-DPF", qty: 2 })])).toBe(2);
  });

  it("counts filter sales by quantity, together with cleanings in one number", () => {
    expect(
      qtyOf([
        line({ sku: "SVC-DPF" }),
        line({ sku: "CDS-DPF-GESI0097", qty: 3, income_account: "Filter Sales" }),
        line({ sku: "CDS-G-1051", qty: 4, income_account: "Gaskets" }),
        line({ sku: "CDS-CL-1051", qty: 2, income_account: null }),
      ]),
    ).toBe(4);
  });

  it("puts a job in the month it was invoiced (Pacific)", () => {
    const rows = monthlyFilterCounts([
      line({ invoiced_at: "2026-11-02T18:00:00Z" }),
      line({ invoiced_at: "2026-12-01T05:00:00Z" }),
      line({ invoiced_at: "2026-12-02T18:00:00Z" }),
    ]);
    expect(rows).toEqual([
      { affiliate_id: "denver", month: "2026-11", qty: 2 },
      { affiliate_id: "denver", month: "2026-12", qty: 1 },
    ]);
  });

  it("leaves out orders that are not invoiced, cancelled or declined by the shop", () => {
    expect(
      qtyOf([
        line({ invoiced_at: null }),
        line({ status: "cancelled" }),
        line({ status: "rejected_by_affiliate" }),
        line({ status: "invoiced" }),
      ]),
    ).toBe(1);
  });

  it("does not count a failed filter on an order whose other filter was cleaned", () => {
    const wo = "wo-b";
    expect(qtyOf([line({ work_order_id: wo, sku: "SVC-DOC" }), line({ work_order_id: wo, sku: "SVC-FAILED" })])).toBe(1);
  });

  it("gives one row per shop and month, and a shop only its own rows", () => {
    const lines = [line({ affiliate_id: "denver" }), line({ affiliate_id: "chicago", qty: 5 }), line({ affiliate_id: "chicago" })];
    expect(monthlyFilterCounts(lines)).toEqual([
      { affiliate_id: "chicago", month: "2026-11", qty: 6 },
      { affiliate_id: "denver", month: "2026-11", qty: 1 },
    ]);
    expect(monthlyFilterCounts(lines, { affiliateId: "denver" })).toEqual([{ affiliate_id: "denver", month: "2026-11", qty: 1 }]);
    expect(monthlyFilterCounts(lines, { affiliateId: "nobody" })).toEqual([]);
  });

  it("drops shops and months with nothing counted, and reads quantities sent as text", () => {
    expect(monthlyFilterCounts([line({ sku: "SVC-LABOR", qty: 3 })])).toEqual([]);
    expect(qtyOf([line({ qty: "2.00" })])).toBe(2);
  });
});
