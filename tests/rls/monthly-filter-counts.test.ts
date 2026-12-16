/**
 * Monthly counts (CDS, 2026-12-16; 20261216000000_monthly_filter_counts.sql).
 *
 * public.filter_count_lines(from, to) returns the lines of the orders invoiced between two
 * Pacific dates, with the income account of the QuickBooks item each line is billed with (the
 * customer's own link, else the link for all customers). CDS gets every shop; a shop gets only
 * its own orders; nobody else gets anything. The income accounts table itself is for the
 * server only. The counting rules (which lines count) are in src/lib/monthly-counts.ts.
 *
 * Fixtures are created with the service role under a per-run id and removed afterwards. The
 * invoices are dated in March 2020, where TEST holds no other invoiced order.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { admin, anon, createLogin, deleteLogins, must, runId, type Login } from "./helpers";

type Row = { work_order_id: string; affiliate_id: string; status: string; invoiced_at: string; sku: string; qty: number | string; income_account: string | null };

const LABEL = `MFC-${runId}`;
let shopA: string;
let shopB: string;
let customer: string;
let otherCustomer: string;
let service: string;
let sale: string;
let cds: Login;
let loginA: Login;
let loginB: Login;
const wos: Record<string, string> = {};

async function insertOne<T extends { id: string }>(table: string, row: Record<string, unknown>): Promise<T> {
  return must(admin.from(table).insert(row).select().single()) as Promise<T>;
}

async function invoicedOrder(name: string, shop: string, cust: string, invoicedAt: string, status = "invoiced") {
  const wo = await insertOne<{ id: string }>("work_orders", {
    customer_id: cust,
    location_label: LABEL,
    fulfillment: "shipping",
    affiliate_id: shop,
    status,
    unit_number: name,
    requested_work: "Test cleaning",
    request_type: "service",
    affiliate_invoice_ref: "INV-1",
  });
  await must(admin.from("work_order_internal").insert({ work_order_id: wo.id, qb_invoice_id: `${LABEL}-${name}`, invoiced_at: invoicedAt }));
  await must(admin.from("work_order_lines").insert({ work_order_id: wo.id, catalog_item_id: service, qty: 1, origin: "cds_order" }));
  await must(admin.from("work_order_lines").insert({ work_order_id: wo.id, catalog_item_id: sale, qty: 2, origin: "cds_order" }));
  wos[name] = wo.id;
}

const lines = async (client: Login["client"]) => {
  const { data, error } = await client.rpc("filter_count_lines", { p_from: "2020-03-01", p_to: "2020-03-31" });
  if (error) throw new Error(error.message);
  return (data as Row[]).filter((r) => Object.values(wos).includes(r.work_order_id));
};

beforeAll(async () => {
  shopA = (await insertOne("affiliates", { short_code: `MFCA-${runId}`, display_name: `Shop MFC A ${runId}` })).id;
  shopB = (await insertOne("affiliates", { short_code: `MFCB-${runId}`, display_name: `Shop MFC B ${runId}` })).id;
  customer = (await insertOne("customers", { code: `MFC-${runId}`, name: `Customer MFC ${runId}` })).id;
  otherCustomer = (await insertOne("customers", { code: `MFCO-${runId}`, name: `Other MFC ${runId}` })).id;
  service = (await insertOne("catalog_items", { sku: `MFCS-${runId}`, category: "service", name: "Test cleaning", tax_class: "labor" })).id;
  sale = (await insertOne("catalog_items", { sku: `MFCP-${runId}`, category: "part", name: "Test filter", tax_class: "parts" })).id;
  await must(
    admin.from("qbo_item_map").insert([
      { customer_id: null, catalog_item_id: sale, qbo_item_id: `MFC1-${runId}`, qbo_item_name: `MFC filter ${runId}` },
      { customer_id: otherCustomer, catalog_item_id: sale, qbo_item_id: `MFC2-${runId}`, qbo_item_name: `MFC filter (Other) ${runId}` },
    ]),
  );
  await must(
    admin.from("qbo_item_income_accounts").insert([
      { qbo_item_id: `MFC1-${runId}`, income_account: "Filter Sales" },
      { qbo_item_id: `MFC2-${runId}`, income_account: "Other Income" },
    ]),
  );
  await invoicedOrder("a1", shopA, customer, "2020-03-10T18:00:00Z");
  await invoicedOrder("a2", shopA, otherCustomer, "2020-03-31T23:30:00Z"); // still March 31 in California
  await invoicedOrder("b1", shopB, customer, "2020-03-12T18:00:00Z");
  await invoicedOrder("late", shopA, customer, "2020-04-01T08:00:00Z"); // April 1 in California
  cds = await createLogin("cds", null);
  loginA = await createLogin("shop", shopA);
  loginB = await createLogin("shop", shopB);
}, 120_000);

afterAll(async () => {
  const errors: string[] = [];
  const step = async (name: string, run: () => Promise<unknown>) => {
    try {
      await run();
    } catch (error) {
      errors.push(`${name}: ${error instanceof Error ? error.message : String(error)}`);
    }
  };
  const suffix = `%-${runId}`;
  const rowIds: string[] = [cds?.id, loginA?.id, loginB?.id, ...Object.values(wos)].filter((v): v is string => !!v);
  await step("find fixture rows", async () => {
    for (const [table, column] of [
      ["customers", "code"],
      ["catalog_items", "sku"],
      ["affiliates", "short_code"],
    ] as const) {
      rowIds.push(...(await must(admin.from(table).select("id").like(column, suffix))).map((r: { id: string }) => r.id));
    }
    rowIds.push(...(await must(admin.from("qbo_item_map").select("id").like("qbo_item_id", suffix))).map((r: { id: string }) => r.id));
  });
  await step("delete work orders", () => must(admin.from("work_orders").delete().eq("location_label", LABEL)));
  await step("delete logins", () => deleteLogins());
  await step("delete income accounts", () => must(admin.from("qbo_item_income_accounts").delete().like("qbo_item_id", suffix)));
  await step("delete catalog items", () => must(admin.from("catalog_items").delete().like("sku", suffix)));
  await step("delete customers", () => must(admin.from("customers").delete().like("code", suffix)));
  await step("delete shops", () => must(admin.from("affiliates").delete().like("short_code", suffix)));
  if (rowIds.length) await step("delete change log rows", () => must(admin.from("audit_log").delete().in("row_id", rowIds)));
  if (errors.length) throw new Error(`cleanup of run ${runId} incomplete: ${errors.join("; ")}`);
}, 120_000);

describe("filter_count_lines", () => {
  it("gives CDS every shop's lines invoiced in the Pacific date range", async () => {
    const rows = await lines(cds.client);
    const ids = new Set(rows.map((r) => r.work_order_id));
    expect(ids).toEqual(new Set([wos.a1, wos.a2, wos.b1]));
    expect(rows).toHaveLength(6);
    const a1 = rows.filter((r) => r.work_order_id === wos.a1);
    expect(a1.map((r) => [r.sku, Number(r.qty), r.affiliate_id, r.status]).sort()).toEqual(
      [
        [`MFCP-${runId}`, 2, shopA, "invoiced"],
        [`MFCS-${runId}`, 1, shopA, "invoiced"],
      ].sort(),
    );
  });

  it("returns the income account of the QuickBooks item the line is billed with", async () => {
    const rows = await lines(cds.client);
    const saleOf = (wo: string) => rows.find((r) => r.work_order_id === wo && r.sku === `MFCP-${runId}`)?.income_account;
    expect(saleOf(wos.a1)).toBe("Filter Sales");
    // The other customer's own QuickBooks item wins over the link for all customers.
    expect(saleOf(wos.a2)).toBe("Other Income");
    expect(rows.find((r) => r.work_order_id === wos.a1 && r.sku === `MFCS-${runId}`)?.income_account).toBeNull();
  });

  it("gives a shop only its own orders", async () => {
    expect(new Set((await lines(loginA.client)).map((r) => r.work_order_id))).toEqual(new Set([wos.a1, wos.a2]));
    expect(new Set((await lines(loginB.client)).map((r) => r.work_order_id))).toEqual(new Set([wos.b1]));
    const { data, error } = await loginA.client.rpc("filter_count_lines", { p_from: "2020-03-01", p_to: "2020-03-31" });
    expect(error).toBeNull();
    expect((data as Row[]).every((r) => r.affiliate_id === shopA)).toBe(true);
  });

  it("refuses anyone who is neither CDS nor an active shop, and a range over a year", async () => {
    const { error } = await anon().rpc("filter_count_lines", { p_from: "2020-03-01", p_to: "2020-03-31" });
    expect(error).not.toBeNull();
    const wide = await cds.client.rpc("filter_count_lines", { p_from: "2019-01-01", p_to: "2020-03-31" });
    expect(wide.error?.message).toMatch(/range/i);
  });

  it("keeps the income accounts table away from signed-in users", async () => {
    for (const login of [cds, loginA]) {
      const { data, error } = await login.client.from("qbo_item_income_accounts").select("qbo_item_id");
      expect(error ?? (data as unknown[]).length === 0).toBeTruthy();
    }
  });
});
