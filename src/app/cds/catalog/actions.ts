"use server";

import { revalidatePath } from "next/cache";
import type { ActionState } from "@/components/cds-admin/ActionForm";
import { checkbox, dbMessage, optionalAmount, optionalText, text, today } from "@/components/cds-admin/server-utils";
import { requireCds } from "@/lib/auth";
import { CATEGORY_LABEL } from "@/lib/format";
import { syncCatalogFromQuickBooks } from "@/lib/qbo/catalog-sync-server";
import { planRateChange } from "@/lib/shop-own-rates";
import { createClient } from "@/lib/supabase/server";

const TAX_CLASSES = ["parts", "labor", "shipping", "exempt"];

export async function saveCatalogItem(id: string | null, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  const item = {
    sku: text(formData, "sku").toUpperCase(),
    category: text(formData, "category"),
    name: text(formData, "name"),
    oe_cross: optionalText(formData, "oe_cross"),
    tax_class: text(formData, "tax_class"),
    shop_selectable: checkbox(formData, "shop_selectable"),
    active: checkbox(formData, "active"),
  };
  if (!item.sku || !item.name) return { error: "SKU and description are required." };
  if (!(item.category in CATEGORY_LABEL)) return { error: "Choose a category." };
  if (!TAX_CLASSES.includes(item.tax_class)) return { error: "Choose a tax class." };
  const shopRate = optionalAmount(formData, "shop_rate");
  const fleetPrice = optionalAmount(formData, "fleet_price");
  if (Number.isNaN(shopRate) || Number.isNaN(fleetPrice)) return { error: "Prices must be numbers of zero or more." };

  const supabase = await createClient();
  let itemId = id;
  if (id) {
    const { error } = await supabase.from("catalog_items").update(item).eq("id", id);
    if (error) return { error: error.code === "23505" ? "Another item already uses that SKU." : dbMessage(error) };
  } else {
    const { data, error } = await supabase.from("catalog_items").insert(item).select("id").single();
    if (error || !data) {
      return { error: error?.code === "23505" ? "An item with that SKU already exists." : dbMessage(error) };
    }
    itemId = data.id as string;
  }

  const { error: rateError } = await supabase.rpc("cds_set_price", {
    p_kind: "shop_rate",
    p_catalog_item: itemId,
    p_customer: null,
    p_amount: shopRate,
  });
  const { error: fleetError } = await supabase.rpc("cds_set_price", {
    p_kind: "fleet",
    p_catalog_item: itemId,
    p_customer: null,
    p_amount: fleetPrice,
  });
  revalidatePath("/cds/catalog");
  revalidatePath("/cds/pricing");
  if (rateError || fleetError) {
    const which = rateError ? "Shop Rate" : "Fleet Price";
    return { error: `The item was saved, but the ${which} was not: ${dbMessage(rateError ?? fleetError)}` };
  }
  return { ok: true, message: id ? "Item saved." : `${item.sku} added.` };
}

/**
 * Sets or clears the Shop Rate of an item for one customer (any shop), from today. With no
 * customer chosen ("All customers") it sets the default Shop Rate, like the item form.
 * `customerId` is bound for a row's Clear button; the add form sends `customer`.
 */
export async function setCustomerShopRate(
  itemId: string,
  customerId: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireCds();
  const clear = text(formData, "intent") === "clear";
  const customer = customerId ?? optionalText(formData, "customer");
  const amount = clear ? null : optionalAmount(formData, "amount");
  if (Number.isNaN(amount)) return { error: "Enter a rate of zero or more." };
  if (!clear && amount === null) return { error: "Enter a rate." };
  if (clear && !customer) return { error: "Choose a customer." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_price", {
    p_kind: "shop_rate",
    p_catalog_item: itemId,
    p_customer: customer,
    p_amount: amount,
  });
  if (error) return { error: dbMessage(error, "Could not save the rate.") };
  revalidatePath("/cds/catalog");
  revalidatePath("/cds/pricing");
  return { ok: true, message: clear ? "Customer rate removed." : "Rate saved." };
}

/**
 * Sets or removes one shop's own Shop Rate of an item (any customer), from today. A shop's
 * own rate wins over the default and is what that shop's new lines get. Same history rule
 * as setCustomerShopRate (cds_set_price), written as direct rows under the CDS RLS policy;
 * existing work order lines keep their rate. The in-house shop is refused: its rate is the
 * CDS cost (setInHouseCost). `shopId` is bound for a listed row; the add form sends `shop`.
 */
export async function setShopOwnRate(
  itemId: string,
  shopId: string | null,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireCds();
  const clear = text(formData, "intent") === "clear";
  const shop = shopId ?? optionalText(formData, "shop");
  const amount = clear ? null : optionalAmount(formData, "amount");
  if (Number.isNaN(amount)) return { error: "Enter a rate of zero or more." };
  if (!clear && amount === null) return { error: "Enter a rate." };
  if (!shop) return { error: "Choose a shop." };

  const supabase = await createClient();
  const { data: shopRow } = await supabase.from("affiliates").select("id, is_in_house").eq("id", shop).maybeSingle();
  if (!shopRow) return { error: "Choose a shop." };
  if ((shopRow as { is_in_house: boolean }).is_in_house) return { error: "For CDS Inc (in-house), set the CDS cost below." };

  const day = today();
  const { data: current, error: readError } = await supabase
    .from("shop_rates")
    .select("id, amount, effective_from")
    .eq("catalog_item_id", itemId)
    .eq("affiliate_id", shop)
    .is("customer_id", null)
    .eq("market", "US")
    .not("amount", "is", null)
    .lte("effective_from", day)
    .or(`effective_to.is.null,effective_to.gt.${day}`)
    .order("effective_from", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (readError) return { error: dbMessage(readError, "Could not save the rate.") };

  for (const step of planRateChange(current as { id: string; amount: string | null; effective_from: string } | null, amount, day)) {
    const rates = supabase.from("shop_rates");
    const { error } =
      step.op === "insert"
        ? await rates.insert({
            catalog_item_id: itemId,
            market: "US",
            affiliate_id: shop,
            customer_id: null,
            amount: step.amount,
            effective_from: day,
          })
        : step.op === "end"
          ? await rates.update({ effective_to: day }).eq("id", step.id)
          : step.op === "update"
            ? await rates.update({ amount: step.amount }).eq("id", step.id)
            : await rates.delete().eq("id", step.id);
    if (error) return { error: dbMessage(error, "Could not save the rate.") };
  }
  revalidatePath("/cds/catalog");
  return { ok: true, message: clear ? "Shop rate removed. That shop now uses the rate for all shops." : "Shop rate saved." };
}

/**
 * Sets or clears the CDS cost of an item (what CDS itself pays, used on work orders of the
 * CDS in-house shop), from today. Leaving the amount empty or Clear ends it.
 */
export async function setInHouseCost(itemId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  const clear = text(formData, "intent") === "clear";
  const amount = clear ? null : optionalAmount(formData, "amount");
  if (Number.isNaN(amount)) return { error: "Enter a cost of zero or more." };

  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_in_house_cost", { p_catalog_item: itemId, p_amount: amount });
  if (error) return { error: dbMessage(error, "Could not save the CDS cost.") };
  revalidatePath("/cds/catalog");
  return { ok: true, message: amount === null ? "CDS cost removed." : "CDS cost saved." };
}

/**
 * "Sync now": the same QuickBooks catalog sync the hourly cron runs (src/lib/qbo/catalog-sync.ts),
 * on the server with the service role after requireCds().
 */
export async function syncCatalogNow(): Promise<ActionState> {
  await requireCds();
  const r = await syncCatalogFromQuickBooks("manual");
  revalidatePath("/cds/catalog");
  if (r.status === "skipped") return { error: r.reason };
  if (r.status === "failed") return { error: `The QuickBooks sync failed: ${r.error ?? "unknown error"}` };
  const parts = [`${r.created} new ${r.created === 1 ? "item" : "items"}`];
  if (r.linked) parts.push(`${r.linked} linked by SKU`);
  return { ok: true, message: `Synced from QuickBooks: ${parts.join(", ")}.` };
}
