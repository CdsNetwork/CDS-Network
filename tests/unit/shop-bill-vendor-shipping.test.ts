/**
 * Shop bills: vendor shipping (CDS accounting, 2026-12-10). The customer invoice's shipping item
 * "Shipping & Handling Fee (G)" (QuickBooks item 710) tracks shipping income and has no expense
 * account, so a shop bill with a shipping line failed (WO 102770). CDS: vendor shipping charges
 * go to "Shipping & Handling" (item 892) on every shop bill, whatever the customer. The item is
 * part of the bill setting (app_settings qbo_bill_line, shipping_item); without it, bills keep
 * using the invoice's item. Customer invoices are not touched.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/auth", () => ({ requireCds: vi.fn(async () => ({ id: "u1", kind: "cds" })) }));
vi.mock("@/lib/qbo/tokens", () => ({ disconnect: vi.fn() }));

let stored: unknown = null;
const upserts: Record<string, unknown>[] = [];
const supabase = {
  from: vi.fn(() => {
    const q = {
      select: () => q,
      eq: () => q,
      maybeSingle: async () => ({ data: stored === null ? null : { value: stored }, error: null }),
      upsert: vi.fn(async (row: Record<string, unknown>) => {
        upserts.push(row);
        return { error: null };
      }),
    };
    return q;
  }),
};
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => supabase) }));

const { buildBillPayload, billSettingValue, itemsWithoutExpenseAccount, parseBillSetting } = await import("@/lib/qbo/bill");
type BillInputs = import("@/lib/qbo/bill").BillInputs;
type BillLineSetting = import("@/lib/qbo/bill").BillLineSetting;
const { saveBillSetting } = await import("@/app/cds/admin/qbo-actions");

const DPF = "aaaaaaaa-0000-4000-8000-000000000001";
const SHIP = "aaaaaaaa-0000-4000-8000-000000000003";
const RYDER = "cccccccc-0000-4000-8000-000000000001";
const OTHER = "cccccccc-0000-4000-8000-000000000002";
const vendorShipping = { id: "892", name: "Shipping & Handling" };
const base: BillLineSetting = { deduction: { kind: "account", id: "88", name: "Freight Savings" }, termsId: null, termsName: null, since: null };

function inputs(customer: "ryder" | "other", setting: BillLineSetting): BillInputs {
  const ryder = customer === "ryder";
  return {
    workOrder: {
      id: "11111111-1111-4111-8111-111111111111",
      woNumber: 102770,
      status: "completed",
      completedAt: "2026-12-09T18:00:00Z",
      shopInvoiceRef: "INV-1",
      customerId: ryder ? RYDER : OTHER,
      customerName: ryder ? "Ryder" : "Penske",
      poNumber: null,
      unitNumber: null,
      shopName: "Diesel Pros Houston",
      shopInHouse: false,
    },
    lines: [
      { catalogItemId: DPF, sku: "SVC-DPF", name: "DPF cleaning", description: null, qty: 1, shopUnitRate: 200 },
      { catalogItemId: SHIP, sku: "SVC-SHIP", name: "Shipping", description: null, qty: 1, shopUnitRate: 45 },
    ],
    deductions: [],
    vendor: { qboVendorId: "301", qboVendorName: "Diesel Pros LLC" },
    setting,
    classId: "12",
    division: null,
    incomeDivisionName: null,
    itemMap: {
      // As in production: 710 for all customers, 892 for Ryder.
      customer: ryder ? { [SHIP]: { qboItemId: "892", qboItemName: "Shipping & Handling" } } : {},
      default: { [DPF]: { qboItemId: "500", qboItemName: "DPF Cleaning" }, [SHIP]: { qboItemId: "710", qboItemName: "Shipping & Handling Fee (G)" } },
      otherCustomers: {},
    },
  };
}

function itemRefs(i: BillInputs) {
  const r = buildBillPayload(i);
  if (!r.ok) throw new Error(r.problems.join(" "));
  return r.payload.Line.map((l) => (l.DetailType === "ItemBasedExpenseLineDetail" ? l.ItemBasedExpenseLineDetail.ItemRef : null));
}

describe("shop bill shipping lines use the vendor shipping item", () => {
  const withItem: BillLineSetting = { ...base, shippingItem: vendorShipping };

  it("uses Shipping & Handling (892) for a customer whose invoice uses 710", () => {
    expect(itemRefs(inputs("other", withItem))[1]).toEqual({ value: "892", name: "Shipping & Handling" });
  });

  it("uses Shipping & Handling (892) for Ryder", () => {
    expect(itemRefs(inputs("ryder", withItem))[1]).toEqual({ value: "892", name: "Shipping & Handling" });
  });

  it("leaves the other lines on the invoice's item", () => {
    expect(itemRefs(inputs("other", withItem))[0]).toEqual({ value: "500", name: "DPF Cleaning" });
    expect(itemRefs(inputs("ryder", withItem))[0]).toEqual({ value: "500", name: "DPF Cleaning" });
  });

  it("does not need the shipping item linked for the customer when the setting has it", () => {
    const i = inputs("other", withItem);
    i.itemMap = { ...i.itemMap, default: { [DPF]: { qboItemId: "500", qboItemName: "DPF Cleaning" } } };
    expect(itemRefs(i)[1]).toEqual({ value: "892", name: "Shipping & Handling" });
  });

  it("without the setting, keeps the invoice's item as before", () => {
    expect(itemRefs(inputs("other", base))[1]).toEqual({ value: "710", name: "Shipping & Handling Fee (G)" });
    expect(itemRefs(inputs("ryder", base))[1]).toEqual({ value: "892", name: "Shipping & Handling" });
  });

  it("the expense account check looks at the item used (892), not 710", () => {
    const r = buildBillPayload(inputs("other", withItem));
    if (!r.ok) throw new Error(r.problems.join(" "));
    const items = [
      { Id: "500", Name: "DPF Cleaning", ExpenseAccountRef: { value: "60" } },
      { Id: "710", Name: "Shipping & Handling Fee (G)" },
      { Id: "892", Name: "Shipping & Handling", ExpenseAccountRef: { value: "61" } },
    ];
    expect(itemsWithoutExpenseAccount(r.payload, items)).toEqual([]);
  });
});

describe("bill setting: shipping_item", () => {
  const stored = { mode: "item", since: "2026-11-20T00:00:00.000Z", deduction: { kind: "account", id: "88", name: "Freight Savings" }, shipping_item: { id: "892", name: "Shipping & Handling" } };

  it("parses and stores the shipping item", () => {
    const s = parseBillSetting(stored);
    expect(s?.shippingItem).toEqual(vendorShipping);
    expect(billSettingValue(s!)).toEqual(stored);
  });

  it("tolerates its absence or an invalid value", () => {
    expect(parseBillSetting({ mode: "item", since: "2026-11-20T00:00:00.000Z" })?.shippingItem ?? null).toBeNull();
    expect(parseBillSetting({ ...stored, shipping_item: { id: "abc", name: "x" } })?.shippingItem ?? null).toBeNull();
    expect(parseBillSetting({ ...stored, shipping_item: "892" })?.shippingItem ?? null).toBeNull();
  });
});

describe("saveBillSetting (Admin > Shop bills) keeps the shipping item", () => {
  beforeEach(() => {
    upserts.length = 0;
  });

  it("preserves shipping_item when CDS saves the form", async () => {
    stored = { mode: "item", since: "2026-11-20T00:00:00.000Z", deduction: { kind: "account", id: "88", name: "Freight Savings" }, shipping_item: { id: "892", name: "Shipping & Handling" } };
    const form = new FormData();
    form.set("bill_terms", "3::Net 30");
    const r = await saveBillSetting({}, form);
    expect(r).toMatchObject({ ok: true });
    expect(upserts).toHaveLength(1);
    expect((upserts[0].value as Record<string, unknown>).shipping_item).toEqual({ id: "892", name: "Shipping & Handling" });
  });

  it("adds none when there was none", async () => {
    stored = { mode: "item", since: "2026-11-20T00:00:00.000Z" };
    const r = await saveBillSetting({}, new FormData());
    expect(r).toMatchObject({ ok: true });
    expect(upserts[0].value).not.toHaveProperty("shipping_item");
  });
});
