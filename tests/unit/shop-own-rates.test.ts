/**
 * A shop's own rates in the CDS catalog (Sarah, CDS, 2026-12-03).
 *
 * Sarah set the Shop Rate of NOx sensor ENV-NOX-1608 to $122, but a line added to WO 102595
 * (shop Enviromotive) still got $189: Enviromotive has its own rate for the item (imported
 * 2026-10-21), and a shop's own rate wins over the default. The catalog only showed default
 * and customer rates. Now the item shows each shop's own rate, CDS can change or remove it
 * (same history rule as the other prices), and the list marks items that have one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
const requireCds = vi.fn(async () => ({ id: "u1", kind: "cds" }));
vi.mock("@/lib/auth", () => ({ requireCds }));
vi.mock("@/lib/qbo/catalog-sync-server", () => ({ syncCatalogFromQuickBooks: vi.fn() }));
vi.mock("@/lib/dates", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/dates")>()),
  pacificToday: () => "2026-12-03",
}));

const ITEM = "item-nox-1608";
const ENVIRO = "shop-enviromotive";
const IN_HOUSE = "shop-cds-in-house";

type Write = { table: string; op: "insert" | "update" | "delete"; values?: unknown; filters: unknown[][] };
let shops: Record<string, { id: string; is_in_house: boolean }>;
let current: { id: string; amount: string | null; effective_from: string } | null;
let writes: Write[];
let writeError: { code?: string; message?: string } | null;
let currentFilters: unknown[][];

/** A fake PostgREST builder: reads return the test state, writes are recorded. */
function builder(table: string) {
  const filters: unknown[][] = [];
  let op: "select" | "insert" | "update" | "delete" = "select";
  let values: unknown;
  const b: Record<string, unknown> = {};
  for (const m of ["select", "eq", "is", "not", "lte", "or", "order", "limit", "gt", "in"]) {
    b[m] = (...args: unknown[]) => {
      if (m !== "select") filters.push([m, ...args]);
      return b;
    };
  }
  b.insert = (v: unknown) => ((op = "insert"), (values = v), b);
  b.update = (v: unknown) => ((op = "update"), (values = v), b);
  b.delete = () => ((op = "delete"), b);
  b.maybeSingle = async () => {
    if (table === "affiliates") {
      const id = filters.find((f) => f[0] === "eq" && f[1] === "id")?.[2] as string;
      return { data: shops[id] ?? null, error: null };
    }
    currentFilters = filters;
    return { data: current, error: null };
  };
  b.then = (resolve: (v: unknown) => unknown) => {
    if (op !== "select") writes.push({ table, op, values, filters });
    return Promise.resolve({ data: null, error: op === "select" ? null : writeError }).then(resolve);
  };
  return b;
}
const supabase = { from: vi.fn((t: string) => builder(t)), rpc: vi.fn(async () => ({ error: null })) };
vi.mock("@/lib/supabase/server", () => ({ createClient: vi.fn(async () => supabase) }));

const { setShopOwnRate } = await import("@/app/cds/catalog/actions");
const { planRateChange, shopOwnRatesByItem, shopOwnRateTag } = await import("@/lib/shop-own-rates");

const form = (fields: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(fields)) f.set(k, v);
  return f;
};

beforeEach(() => {
  shops = { [ENVIRO]: { id: ENVIRO, is_in_house: false }, [IN_HOUSE]: { id: IN_HOUSE, is_in_house: true } };
  current = { id: "rate-189", amount: "189.00", effective_from: "2026-10-21" };
  writes = [];
  writeError = null;
  currentFilters = [];
  supabase.rpc.mockClear();
});

describe("shopOwnRatesByItem: the shop's own rate in effect per item", () => {
  const r = (catalog_item_id: string, affiliate_id: string, amount: string | null, effective_from: string) => ({
    catalog_item_id,
    affiliate_id,
    amount,
    effective_from,
  });

  it("keeps the latest row per shop and item (rows come oldest first)", () => {
    const m = shopOwnRatesByItem([r(ITEM, ENVIRO, "150.00", "2026-01-01"), r(ITEM, ENVIRO, "189.00", "2026-10-21")], IN_HOUSE);
    expect(m.get(ITEM)?.get(ENVIRO)?.amount).toBe("189.00");
    expect(m.get(ITEM)?.size).toBe(1);
  });

  it("leaves out the in-house shop (it has its own CDS cost field)", () => {
    const m = shopOwnRatesByItem([r(ITEM, IN_HOUSE, "90.00", "2026-11-10")], IN_HOUSE);
    expect(m.get(ITEM)).toBeUndefined();
  });

  it("skips a row without an amount, like the database", () => {
    const m = shopOwnRatesByItem([r(ITEM, ENVIRO, "189.00", "2026-10-21"), r(ITEM, ENVIRO, null, "2026-11-01")], null);
    expect(m.get(ITEM)?.get(ENVIRO)?.amount).toBe("189.00");
  });
});

describe("shopOwnRateTag: the mark in the catalog list", () => {
  it("names the shop and amount when one shop has its own rate", () => {
    expect(shopOwnRateTag([{ shopName: "Enviromotive", amount: "189.00" }])).toBe("Shop rate: Enviromotive $189.00");
  });

  it("counts the shops when there are several", () => {
    expect(
      shopOwnRateTag([
        { shopName: "Enviromotive", amount: "189.00" },
        { shopName: "Diesel Pro", amount: "150" },
      ]),
    ).toBe("2 shops' own rates");
  });

  it("is empty with no shop's own rate", () => {
    expect(shopOwnRateTag([])).toBeNull();
  });
});

describe("planRateChange: same history rule as cds_set_price", () => {
  const cur = { id: "r1", amount: "189.00", effective_from: "2026-10-21" };

  it("a change starts a new rate from today and ends the current one today", () => {
    expect(planRateChange(cur, 122, "2026-12-03")).toEqual([
      { op: "insert", amount: 122 },
      { op: "end", id: "r1" },
    ]);
  });

  it("a second change on the same day replaces today's row", () => {
    expect(planRateChange({ ...cur, effective_from: "2026-12-03" }, 122, "2026-12-03")).toEqual([
      { op: "update", id: "r1", amount: 122 },
    ]);
  });

  it("removing ends the current row today, or deletes a row that started today", () => {
    expect(planRateChange(cur, null, "2026-12-03")).toEqual([{ op: "end", id: "r1" }]);
    expect(planRateChange({ ...cur, effective_from: "2026-12-03" }, null, "2026-12-03")).toEqual([{ op: "delete", id: "r1" }]);
  });

  it("does nothing when the amount is the same or there is nothing to remove", () => {
    expect(planRateChange(cur, 189, "2026-12-03")).toEqual([]);
    expect(planRateChange(null, null, "2026-12-03")).toEqual([]);
  });

  it("adds a first rate from today", () => {
    expect(planRateChange(null, 150, "2026-12-03")).toEqual([{ op: "insert", amount: 150 }]);
  });
});

describe("setShopOwnRate action", () => {
  it("changes Enviromotive's rate: new row from today, current row ends today", async () => {
    const res = await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "122" }));
    expect(res).toEqual({ ok: true, message: "Shop rate saved." });
    expect(writes).toHaveLength(2);
    expect(writes[0]).toMatchObject({
      table: "shop_rates",
      op: "insert",
      values: { catalog_item_id: ITEM, market: "US", affiliate_id: ENVIRO, customer_id: null, amount: 122, effective_from: "2026-12-03" },
    });
    expect(writes[1]).toMatchObject({ table: "shop_rates", op: "update", values: { effective_to: "2026-12-03" } });
    expect(writes[1].filters).toContainEqual(["eq", "id", "rate-189"]);
    // It read the shop's own row in effect today, for any customer.
    expect(currentFilters).toContainEqual(["eq", "catalog_item_id", ITEM]);
    expect(currentFilters).toContainEqual(["eq", "affiliate_id", ENVIRO]);
    expect(currentFilters).toContainEqual(["is", "customer_id", null]);
    expect(currentFilters).toContainEqual(["lte", "effective_from", "2026-12-03"]);
  });

  it("removes the rate: the current row ends today", async () => {
    const res = await setShopOwnRate(ITEM, ENVIRO, {}, form({ intent: "clear" }));
    expect(res).toEqual({ ok: true, message: "Shop rate removed. That shop now uses the rate for all shops." });
    expect(writes).toEqual([expect.objectContaining({ op: "update", values: { effective_to: "2026-12-03" } })]);
  });

  it("adds a rate for a shop chosen in the form", async () => {
    current = null;
    const res = await setShopOwnRate(ITEM, null, {}, form({ shop: ENVIRO, amount: "150.50" }));
    expect(res.ok).toBe(true);
    expect(writes).toEqual([expect.objectContaining({ op: "insert", values: expect.objectContaining({ affiliate_id: ENVIRO, amount: 150.5 }) })]);
  });

  it("refuses bad input without writing", async () => {
    expect(await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "-5" }))).toEqual({ error: "Enter a rate of zero or more." });
    expect(await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "abc" }))).toEqual({ error: "Enter a rate of zero or more." });
    expect(await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "" }))).toEqual({ error: "Enter a rate." });
    expect(await setShopOwnRate(ITEM, null, {}, form({ amount: "100" }))).toEqual({ error: "Choose a shop." });
    expect(await setShopOwnRate(ITEM, "no-such-shop", {}, form({ amount: "100" }))).toEqual({ error: "Choose a shop." });
    expect(await setShopOwnRate(ITEM, IN_HOUSE, {}, form({ amount: "100" }))).toEqual({
      error: "For CDS Inc (in-house), set the CDS cost below.",
    });
    expect(writes).toEqual([]);
  });

  it("requires a CDS login", async () => {
    requireCds.mockClear();
    await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "122" }));
    expect(requireCds).toHaveBeenCalled();
  });

  it("reports a database error", async () => {
    writeError = { code: "42501", message: "denied" };
    expect(await setShopOwnRate(ITEM, ENVIRO, {}, form({ amount: "122" }))).toEqual({
      error: "You do not have permission to do this.",
    });
  });
});

describe("catalog page", () => {
  const root = join(fileURLToPath(import.meta.url), "../../..");
  const page = readFileSync(join(root, "src/app/cds/catalog/page.tsx"), "utf8");

  it("loads every shop's own rate in effect (any customer)", () => {
    expect(page).toMatch(/\.not\("affiliate_id", "is", null\)\s*\.is\("customer_id", null\)/);
    expect(page).toContain("shopOwnRatesByItem(");
  });

  it("shows the shop's own rates on the item, with change and remove", () => {
    expect(page).toContain("<ShopOwnRates");
    expect(page).toMatch(/Shop(&apos;|')s own rates/);
    expect(page).toContain("setShopOwnRate.bind(null, item.id, r.affiliate_id)");
    expect(page).toMatch(/That shop's new lines then use the rate for all shops/);
  });

  it("marks items with a shop's own rate in the list", () => {
    expect(page).toContain("shopOwnRateTag(");
  });

  it("no longer says per-shop rates are not shown", () => {
    expect(page).not.toContain("Per-shop rates are not shown here.");
    const plain = page.replace(/&apos;/g, "'").replace(/\s+/g, " ");
    expect(plain).toContain("A shop's own rate (shown on the item) applies on that shop's work orders instead of the default.");
  });

  it("has no em or en dashes", () => {
    expect(page).not.toMatch(/[\u2013\u2014]/);
  });
});
