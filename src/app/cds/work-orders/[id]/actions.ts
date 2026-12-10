"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { ActionState } from "@/components/cds-wo/ActionForm";
import {
  canEditLineDescription,
  canEditRequestTypeOnly,
  canEditUnitOrLocationOnly,
  FULFILLMENT_AFTER_DISPATCH,
  isUuid,
  LABELS_KEEP_OLD_ADDRESS_NOTE,
  linesLocked,
  PO_IN_QUICKBOOKS_NOTE,
  REQUEST_TYPE_LABEL,
  REVIEW_STATUSES,
  text,
} from "@/components/cds-wo/util";
import { parseWoNumber } from "@/components/cds-wo/linked-orders";
import { money, woLabel } from "@/lib/format";
import { requireCds } from "@/lib/auth";
import { recordSync } from "@/lib/integration-sync";
import { noteBody } from "@/lib/notes";
import { customerPriceInput, lineDescriptionInput, passThroughInput, pricedLineInput, shopRateInput } from "@/lib/pass-through";
import { emailCdsAfter } from "@/lib/portal-email-send";
import { emailShopAfter } from "@/lib/shop-email-send";
import { INTERNAL_STATUS_LABEL, parseInternalStatus } from "@/lib/internal-status";
import { invoiceBlockReason, invoicedOutcome, invoiceLocked, movesToInvoiced, qbInvoiceIdOf } from "@/lib/invoice-lock";
import { createInvoice, getInvoice, listClasses, qboLookups, type CreatedInvoice } from "@/lib/qbo/api";
import { billState } from "@/lib/qbo/bill";
import { loadBillInputs } from "@/lib/qbo/bill-input";
import { createShopBill } from "@/lib/qbo/bill-server";
import { QboError } from "@/lib/qbo/client";
import { changedSinceNote, claimInvoice, finishInvoice, invoiceSnapshot } from "@/lib/qbo/invoice-claim";
import { cents, type ItemTextLine, type QboInvoicePayload } from "@/lib/qbo/invoice";
import { GesiShippingItemError, shippingRefusalMessage, ShippingNotAllowedError } from "@/lib/qbo/invoice-shipping";
import { parseShippingOverride } from "@/lib/customer-shipping";
import { loadInvoice, type CombinedInvoice, type InvoiceState } from "@/lib/qbo/invoice-input";
import {
  cachedSubCustomer,
  resolveInvoiceQbo,
  saveSubCustomer,
  type InvoiceTarget,
  type ResolvedInvoice,
} from "@/lib/qbo/invoice-qbo";
import { createdNote, type PendingQbInvoice } from "@/lib/qbo/pending";
import { findShopClass, saveShopClass, type ShopClass } from "@/lib/qbo/shop-class";
import { qboApi } from "@/lib/qbo/tokens";
import { createClient } from "@/lib/supabase/server";
import { qbInvoiceAmounts, type QbInvoiceAmounts } from "@/lib/tax";
import {
  ATTACHMENT_BUCKET,
  checkFile,
  checkMeta,
  isUploadPathFor,
  storedNote,
  type DeclaredFile,
  type PrepareResult,
  type UploadMeta,
} from "@/lib/attachments";
import { discardUnrecorded, signedUploadTarget, storedObject } from "@/lib/attachment-storage";
import { questionNote } from "@/components/cds-wo/question-pending";
import { DELETE_NOT_ALLOWED, deletedHref, storagePathsToRemove } from "@/lib/work-order-delete";

const REQUEST_TYPES = ["service", "parts_only"];
const FULFILLMENT = ["pickup", "shipping", "supplier_direct", "unspecified"];
const DIRECTIONS = ["customer_to_affiliate", "affiliate_to_customer", "cds_to_customer", "customer_to_cds", "supplier_to_customer"];
const CARRIERS = ["UPS", "FedEx", "USPS", "Other"];
const SHIPMENT_STATUSES = [
  "label_needed",
  "label_created",
  "awaiting_pickup",
  "picked_up",
  "in_transit",
  "out_for_delivery",
  "delivered",
  "delayed",
  "exception",
  "address_problem",
  "no_scan",
];
const CDS_STATUS_MOVES = ["delivered", "ready_to_invoice", "cancelled", "pending_review"];

function done(woId: string, ok: string): ActionState {
  revalidatePath(`/cds/work-orders/${woId}`);
  revalidatePath("/cds");
  return { ok, at: Date.now() };
}

/** Optional money / number field: empty -> null, bad -> NaN. */
function optionalNumber(value: FormDataEntryValue | null): number | null {
  const s = text(value);
  if (!s) return null;
  return Number(s);
}

/**
 * The order's status, and whether it is locked by its customer invoice: invoiced, or it has a
 * QuickBooks invoice while the shop is still working (@/lib/invoice-lock). Null when not found.
 */
async function orderState(supabase: Awaited<ReturnType<typeof createClient>>, woId: string) {
  const { data } = await supabase
    .from("work_orders")
    .select("status, work_order_internal(qb_invoice_id, qb_bill_id), qbo_shop_bills(qb_bill_id)")
    .eq("id", woId)
    .maybeSingle();
  if (!data) return null;
  const status = data.status as string;
  const internal = Array.isArray(data.work_order_internal) ? data.work_order_internal[0] : data.work_order_internal;
  const bill = Array.isArray(data.qbo_shop_bills) ? data.qbo_shop_bills[0] : data.qbo_shop_bills;
  return {
    status,
    invoiced: invoiceLocked(status, qbInvoiceIdOf(data.work_order_internal)),
    // The shop's bill is in QuickBooks: the lines it was made from no longer change.
    billed: !!((internal as { qb_bill_id?: string | null } | null)?.qb_bill_id || (bill as { qb_bill_id?: string | null } | null)?.qb_bill_id),
  };
}

export async function dispatchWorkOrder(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  const shop = text(formData.get("affiliate_id"));
  if (!isUuid(woId)) return { error: "Work order not found." };
  if (!isUuid(shop)) return { error: "Choose a shop to dispatch to." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_dispatch_work_order", { p_work_order: woId, p_affiliate: shop });
  if (error) return { error: error.message };
  emailCdsAfter("sent", woId);
  // The shop's own new job email, when CDS turned its emails on (queued by the database).
  emailShopAfter(woId);
  return done(woId, "Dispatched. The shop can now see this work order.");
}

type OrderLocation = { code: string; name: string; region: string | null; market: string; routing_notes: string | null };

/**
 * What a new order gets from its location (Create Work Order and email intake), for an order
 * whose location changed: the location's routing notes and the state's starting tax. A tax rate
 * CDS set by hand, or no tax for an exempt customer (kept by the database), stays. Returns the
 * error message, or null.
 */
async function applyLocationToInternal(
  supabase: Awaited<ReturnType<typeof createClient>>,
  woId: string,
  location: OrderLocation | null,
): Promise<string | null> {
  const internalUpdate: Record<string, unknown> = { routing_notes: location?.routing_notes ?? null };
  const { data: internal } = await supabase.from("work_order_internal").select("tax_source").eq("work_order_id", woId).maybeSingle();
  const taxSource = (internal?.tax_source as string | null | undefined) ?? null;
  if (taxSource === null || taxSource === "state_fallback") {
    const { data: rate } = location?.region
      ? await supabase
          .from("tax_rates")
          .select("rate, taxes_parts, taxes_labor, taxes_shipping")
          .eq("market", location.market)
          .eq("region", location.region)
          .is("postal_code", null)
          .maybeSingle()
      : { data: null };
    // Without a state rate: the column defaults, as private.starting_tax gives a new order.
    Object.assign(
      internalUpdate,
      rate
        ? {
            tax_rate: rate.rate,
            tax_parts: rate.taxes_parts,
            tax_labor: rate.taxes_labor,
            tax_shipping: rate.taxes_shipping,
            tax_jurisdiction: location!.region,
            tax_source: "state_fallback",
          }
        : { tax_rate: 0, tax_parts: true, tax_labor: false, tax_shipping: true, tax_jurisdiction: null, tax_source: null },
    );
  }
  const { error } = await supabase.from("work_order_internal").update(internalUpdate).eq("work_order_id", woId);
  return error ? error.message : null;
}

export async function updateWorkOrderFields(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const unit = text(formData.get("unit_number"));
  const requested = text(formData.get("requested_work"));
  const label = text(formData.get("location_label"));
  const requestType = text(formData.get("request_type"));
  const fulfillment = text(formData.get("fulfillment"));
  if (!unit || !requested) return { error: "Unit number and requested work are required." };
  if (!label) return { error: "Location is required." };
  if (!REQUEST_TYPES.includes(requestType)) return { error: "Choose a request type." };
  if (!FULFILLMENT.includes(fulfillment)) return { error: "Choose a fulfillment method." };
  const poNumber = text(formData.get("po_number"));
  const partNumber = text(formData.get("customer_part_number"));
  const manufacturer = text(formData.get("customer_manufacturer"));
  const siteAddress = text(formData.get("site_address"));
  const limits: [string, number][] = [
    [unit, 100],
    [poNumber, 100],
    [partNumber, 200],
    [manufacturer, 100],
    [label, 200],
    [siteAddress, 500],
    [requested, 2000],
  ];
  const tooLong = limits.find(([value, max]) => value.length > max);
  if (tooLong) return { error: `Text is too long (max ${tooLong[1]} characters)` };

  const customerId = text(formData.get("customer_id"));
  const locationId = text(formData.get("location_id"));
  if (!isUuid(customerId)) return { error: "Choose a customer." };
  if (locationId && !isUuid(locationId)) return { error: "Choose a location from the list, or clear it." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, customer_id, location_id, work_order_internal(qb_invoice_id)")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  if (!REVIEW_STATUSES.includes(current.status)) return { error: "Order details can only be edited while the order is in review." };

  const customerChanged = customerId !== current.customer_id;
  const locationChanged = (locationId || null) !== current.location_id;
  // The QuickBooks invoice is billed to this customer and location (the database refuses too).
  if ((customerChanged || locationChanged) && invoiceLocked(current.status, qbInvoiceIdOf(current.work_order_internal))) {
    return { error: "The customer and location cannot change after the order is invoiced in QuickBooks." };
  }
  if (customerChanged) {
    const [cust, lines] = await Promise.all([
      supabase.from("customers").select("id").eq("id", customerId).maybeSingle(),
      supabase.from("work_order_lines").select("id", { count: "exact", head: true }).eq("work_order_id", woId),
    ]);
    if (cust.error || lines.error) return { error: "The work order could not be read. Try again." };
    if (!cust.data) return { error: "Choose a customer." };
    // Line prices were fixed for the current customer when the lines were added.
    if (lines.count) {
      return { error: "This order has services or parts priced for the current customer. Remove them, change the customer, then add them again." };
    }
  }
  let location: OrderLocation | null = null;
  if (locationId && (locationChanged || customerChanged)) {
    const { data, error: locError } = await supabase
      .from("customer_locations")
      .select("code, name, region, market, routing_notes")
      .eq("id", locationId)
      .eq("customer_id", customerId)
      .maybeSingle();
    if (locError) return { error: "The location could not be read. Try again." };
    if (!data) return { error: "That location does not belong to this customer." };
    location = data;
  }

  const { error } = await supabase
    .from("work_orders")
    .update({
      customer_id: customerId,
      location_id: locationId || null,
      unit_number: unit,
      po_number: poNumber || null,
      customer_part_number: partNumber || null,
      customer_manufacturer: manufacturer || null,
      location_label: label,
      site_address: siteAddress || null,
      requested_work: requested,
      request_type: requestType,
      fulfillment,
    })
    .eq("id", woId);
  if (error) return { error: error.message };

  // What a new order gets from its location (Create Work Order and email intake).
  const internalError = locationChanged ? await applyLocationToInternal(supabase, woId, location) : null;

  const changes = [
    customerChanged ? "customer changed" : null,
    locationChanged ? (location ? `customer location set to ${location.code} ${location.name}` : "customer location cleared") : null,
  ].filter(Boolean);
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: changes.length ? `Order details edited by CDS: ${changes.join(", ")}` : "Order details edited by CDS",
    shop_visible: false,
  });
  if (internalError) return { error: `Order details saved, but the routing notes and tax were not: ${internalError}` };
  return done(woId, "Order details saved.");
}

/**
 * The PO alone, at any status but cancelled (Sarah, CDS, 2026-11-17: a PO often comes after
 * the shop accepted). In review the Edit order box saves it with the other fields. The
 * database still refuses a change while a QuickBooks invoice is being created
 * (private.invoice_inputs_locked). An invoice already in QuickBooks is not changed: CDS is told
 * to change the PO there too.
 */
export async function updateWorkOrderPo(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const po = text(formData.get("po_number"));
  if (po.length > 100) return { error: "The PO is too long (max 100 characters)." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, po_number, work_order_internal(qb_invoice_id)")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  if (current.status === "cancelled") return { error: "The PO of a cancelled order cannot change." };

  const { error } = await supabase.from("work_orders").update({ po_number: po || null }).eq("id", woId);
  if (error) return { error: error.message };
  const before = (current.po_number as string | null) ?? null;
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `PO changed by CDS: ${before ?? "none"} to ${po || "none"}`,
    shop_visible: false,
  });
  const inQuickBooks = qbInvoiceIdOf(current.work_order_internal) !== null;
  return done(woId, inQuickBooks ? `PO saved. ${PO_IN_QUICKBOOKS_NOTE}` : "PO saved.");
}

/**
 * The customer's part number alone, at any status but cancelled, like the PO (Sarah, CDS,
 * 2026-11-20: the Part # Ryder gives should reach the shop). In review the Edit order box
 * saves it with the other fields. The shop sees it on its job page and in its emails.
 */
export async function updateWorkOrderPartNumber(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const part = text(formData.get("customer_part_number"));
  if (part.length > 200) return { error: "The part number is too long (max 200 characters)." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, customer_part_number")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  if (current.status === "cancelled") return { error: "The part number of a cancelled order cannot change." };

  const { error } = await supabase.from("work_orders").update({ customer_part_number: part || null }).eq("id", woId);
  if (error) return { error: error.message };
  const before = (current.customer_part_number as string | null) ?? null;
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Part # changed by CDS: ${before ?? "none"} to ${part || "none"}`,
    shop_visible: false,
  });
  return done(woId, "Part # saved.");
}

/**
 * The manufacturer the customer's request names, alone, at any status but cancelled, like the
 * PO and Part # (Sarah, CDS, 2026-11-23: the shop should see it). In review the Edit order box
 * saves it with the other fields. The shop sees it on its job page and in its emails.
 */
export async function updateWorkOrderManufacturer(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const manufacturer = text(formData.get("customer_manufacturer"));
  if (manufacturer.length > 100) return { error: "The manufacturer is too long (max 100 characters)." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, customer_manufacturer")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  if (current.status === "cancelled") return { error: "The manufacturer of a cancelled order cannot change." };

  const { error } = await supabase.from("work_orders").update({ customer_manufacturer: manufacturer || null }).eq("id", woId);
  if (error) return { error: error.message };
  const before = (current.customer_manufacturer as string | null) ?? null;
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Manufacturer (customer) changed by CDS: ${before ?? "none"} to ${manufacturer || "none"}`,
    shop_visible: false,
  });
  return done(woId, "Manufacturer saved.");
}

/**
 * The unit number alone after dispatch (Sarah, CDS, 2026-11-24: a wrong unit needed a decline
 * and a new dispatch), until the customer invoice exists (canEditUnitOrLocationOnly: the unit is
 * in the invoice memo). In review the Edit order box saves it with the other fields. The
 * database also refuses it while a QuickBooks invoice is being created
 * (private.invoice_inputs_locked); its message is shown as is. The shop sees the new unit on its
 * job page; no email is sent.
 */
export async function updateWorkOrderUnit(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const unit = text(formData.get("unit_number"));
  if (!unit) return { error: "The unit number is required." };
  if (unit.length > 100) return { error: "The unit number is too long (max 100 characters)." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, unit_number, work_order_internal(qb_invoice_id)")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  const refusal = unitOrLocationRefusal(current.status as string, qbInvoiceIdOf(current.work_order_internal), "unit number");
  if (refusal) return { error: refusal };
  const before = (current.unit_number as string | null) ?? null;
  if (before === unit) return done(woId, "Unit # unchanged.");

  const { error } = await supabase.from("work_orders").update({ unit_number: unit }).eq("id", woId);
  if (error) return { error: error.message };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Unit # changed by CDS: ${before ?? "none"} to ${unit}`,
    shop_visible: false,
  });
  return done(woId, "Unit # saved.");
}

/**
 * The customer location alone after dispatch (Sarah, CDS, 2026-11-24: an order without a
 * location has no ship-to address for the invoice's sales tax, and the location could only be
 * set by having the shop decline). One of the order's own customer's locations, in the order's
 * market (its lines are priced there). It sets what the Edit order picker sets (location, label,
 * ship-to address) and what a new order gets from its location (routing notes, starting tax:
 * applyLocationToInternal). The shop, fulfillment, shipments and lines stay; shipping labels
 * already made keep the old address. Allowed until the customer invoice exists
 * (canEditUnitOrLocationOnly); the database also refuses it while the invoice is being created
 * (private.invoice_inputs_locked) and once it exists (private.order_locked_when_invoiced).
 */
export async function updateWorkOrderLocation(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const locationId = text(formData.get("location_id"));
  if (!isUuid(locationId)) return { error: "Choose a location from the list." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, customer_id, location_id, location_label, market, work_order_internal(qb_invoice_id)")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  const refusal = unitOrLocationRefusal(current.status as string, qbInvoiceIdOf(current.work_order_internal), "customer location");
  if (refusal) return { error: refusal };
  if (current.location_id === locationId) return done(woId, "Location unchanged.");

  const { data: location, error: locError } = await supabase
    .from("customer_locations")
    .select("code, name, address_raw, region, market, routing_notes")
    .eq("id", locationId)
    .eq("customer_id", current.customer_id)
    .maybeSingle();
  if (locError) return { error: "The location could not be read. Try again." };
  if (!location) return { error: "That location does not belong to this order's customer." };
  if (location.market !== current.market) {
    return { error: "That location is in another market than this order. Its prices are for its own market." };
  }

  const label = `${location.code} ${location.name}`.slice(0, 200);
  const { error } = await supabase
    .from("work_orders")
    .update({ location_id: locationId, location_label: label, site_address: (location.address_raw as string | null)?.slice(0, 500) || null })
    .eq("id", woId);
  if (error) return { error: error.message };
  const internalError = await applyLocationToInternal(supabase, woId, location as OrderLocation);

  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Customer location changed by CDS: ${(current.location_label as string | null) ?? "none"} to ${label}`,
    shop_visible: false,
  });
  if (internalError) return { error: `Location saved, but the routing notes and tax were not: ${internalError}` };
  const { count } = await supabase
    .from("shipment_labels")
    .select("id", { count: "exact", head: true })
    .eq("work_order_id", woId)
    .eq("status", "active");
  return done(woId, count ? `Location saved. ${LABELS_KEEP_OLD_ADDRESS_NOTE}` : "Location saved.");
}

/** Why the unit or location cannot change here now, or null (canEditUnitOrLocationOnly). */
function unitOrLocationRefusal(status: string, qbInvoiceId: string | null, what: string): string | null {
  if (canEditUnitOrLocationOnly(status, qbInvoiceId)) return null;
  if (REVIEW_STATUSES.includes(status)) return `Change the ${what} in the Edit order box while the order is in review.`;
  if (status === "cancelled") return `The ${what} of a cancelled order cannot change.`;
  return `The ${what} cannot change once the order is invoiced in QuickBooks.`;
}

/**
 * The fulfillment method alone after dispatch, shipping or shop pickup (Sarah, CDS, 2026-11-24:
 * a wrong method needed a decline and a new dispatch), until the order is invoiced and while the
 * shop's bill is not in QuickBooks (canEditFulfillmentOnly). public.cds_set_fulfillment
 * (20261124000000_fulfillment_after_dispatch.sql) enforces every rule and logs the change (CDS
 * only): a purchased label must be voided before switching to pickup, switching to shipping
 * clears the pickup day and window, the shop's bill and invoice locks. Its refusal is shown as
 * is. The shop sees the new method on its job page; no email is sent.
 */
export async function updateWorkOrderFulfillment(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const fulfillment = text(formData.get("fulfillment"));
  if (!(FULFILLMENT_AFTER_DISPATCH as readonly string[]).includes(fulfillment)) return { error: "Choose shipping or shop pickup." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_orders")
    .select("status, fulfillment, pickup_window, work_order_internal(qb_invoice_id)")
    .eq("id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  const refusal = unitOrLocationRefusal(current.status as string, qbInvoiceIdOf(current.work_order_internal), "fulfillment");
  if (refusal) return { error: refusal };
  if (current.fulfillment === fulfillment) return done(woId, "Fulfillment unchanged.");

  const { error } = await supabase.rpc("cds_set_fulfillment", { p_work_order: woId, p_fulfillment: fulfillment });
  if (error) return { error: error.message };

  if (fulfillment === "shipping") return done(woId, "Fulfillment saved: shipping. The pickup day and window were cleared.");
  const notes = ["Fulfillment saved: shop pickup."];
  notes.push(
    current.status === "awaiting_acceptance"
      ? "The shop chooses the pickup day and window when it accepts."
      : current.pickup_window
        ? "The shop can change the pickup day and window on its job."
        : "The pickup window shows Need to coordinate until the shop sets the day and window on its job.",
  );
  const { count } = await supabase.from("shipments").select("id", { count: "exact", head: true }).eq("work_order_id", woId);
  if (count) notes.push(`The order still has ${count === 1 ? "1 shipment leg" : `${count} shipment legs`} in Logistics: remove them there if they are not needed.`);
  return done(woId, notes.join(" "));
}

/**
 * The request type alone, while the shop has the job (Sarah, CDS, 2026-11-18: a filter failed
 * and a part is sold instead, so the order becomes Parts Only and the shop is not asked for
 * measurements). Only request_type changes: fulfillment and the lines stay as they are. In
 * review the Edit order box saves it with the other fields; once the shop completed the job,
 * or the order is invoiced or cancelled, it is fixed (canEditRequestTypeOnly). The shop's job
 * page and shop_complete_work_order read request_type, so they follow at once.
 */
export async function updateWorkOrderRequestType(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const requestType = text(formData.get("request_type"));
  if (!REQUEST_TYPES.includes(requestType)) return { error: "Choose a request type." };

  const supabase = await createClient();
  const { data: current, error: readError } = await supabase.from("work_orders").select("status, request_type").eq("id", woId).maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  if (!canEditRequestTypeOnly(current.status as string)) {
    return { error: "The request type can only change here while the shop has the job, before it is completed." };
  }
  const before = current.request_type as string;
  if (before === requestType) return done(woId, "Request type unchanged.");

  const { error } = await supabase.from("work_orders").update({ request_type: requestType }).eq("id", woId);
  if (error) return { error: error.message };
  const label = (t: string) => REQUEST_TYPE_LABEL[t] ?? t;
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Request type changed by CDS: ${label(before)} to ${label(requestType)}`,
    shop_visible: false,
  });
  return done(woId, "Request type saved.");
}

/**
 * Links this work order to another one by WO number, or removes the link when the field is
 * empty (linked work orders, Sarah, CDS, 2026-11-17). CDS only: the link is in
 * public.work_order_links, which shops cannot read. The two get one customer invoice
 * (createQuickBooksInvoice, @/lib/qbo/invoice-combined); the database refuses linking a work
 * order that has its invoice, a third work order, and unlinking once the invoice is started
 * (20261119080000_combined_invoice.sql), and its message is shown as is.
 */
export async function linkWorkOrder(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const raw = text(formData.get("linked_wo_number"));
  const n = raw ? parseWoNumber(raw) : null;
  if (raw && n === null) return { error: "Enter a WO number, for example 104101." };

  const supabase = await createClient();
  const { data: current } = await supabase.from("work_orders").select("id, wo_number").eq("id", woId).maybeSingle();
  if (!current) return { error: "Work order not found." };

  let target: { id: string; wo_number: number } | null = null;
  if (n !== null) {
    const { data, error } = await supabase.from("work_orders").select("id, wo_number").eq("wo_number", n).maybeSingle();
    if (error) return { error: "The work order could not be read. Try again." };
    if (!data) return { error: `No work order ${woLabel(n)}.` };
    if (data.id === woId) return { error: "A work order cannot be linked to itself." };
    target = data as { id: string; wo_number: number };
  }

  const { data: before } = await supabase.from("work_order_links").select("linked_work_order_id").eq("work_order_id", woId).maybeSingle();
  const previous = (before?.linked_work_order_id as string | null | undefined) ?? null;
  if (!target && !previous) return done(woId, "No link to remove.");
  const { error } = target
    ? await supabase.from("work_order_links").upsert({ work_order_id: woId, linked_work_order_id: target.id })
    : await supabase.from("work_order_links").delete().eq("work_order_id", woId);
  if (error) return { error: error.message };

  // CDS-only events on this order and on the other one (the one linked now, or the one unlinked).
  const own = woLabel(current.wo_number as number);
  const other = target?.id ?? previous;
  const message = target ? `Linked to ${woLabel(target.wo_number)} by CDS` : "Link to another work order removed by CDS";
  const otherMessage = target ? `${own} linked to this work order by CDS` : `Link from ${own} removed by CDS`;
  const event = (work_order_id: string, msg: string) => ({ work_order_id, actor_id: profile.id, event_type: "edit", message: msg, shop_visible: false });
  await supabase.from("work_order_events").insert([event(woId, message), ...(other ? [event(other, otherMessage)] : [])]);
  if (other) revalidatePath(`/cds/work-orders/${other}`);
  return done(woId, target ? `Linked to ${woLabel(target.wo_number)}.` : "Link removed.");
}

export async function addShipment(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const direction = text(formData.get("direction"));
  const carrier = text(formData.get("carrier"));
  const status = text(formData.get("status"));
  const tracking = text(formData.get("tracking_number"));
  const quoted = optionalNumber(formData.get("quoted_cost"));
  const actual = optionalNumber(formData.get("actual_cost"));
  if (!DIRECTIONS.includes(direction)) return { error: "Choose a direction." };
  if (!CARRIERS.includes(carrier)) return { error: "Choose a carrier." };
  if (!SHIPMENT_STATUSES.includes(status)) return { error: "Choose a shipment status." };
  if ((quoted !== null && !(quoted >= 0)) || (actual !== null && !(actual >= 0))) {
    return { error: "Costs must be numbers of zero or more." };
  }

  const supabase = await createClient();
  const { data: shipment, error } = await supabase
    .from("shipments")
    .insert({
      work_order_id: woId,
      direction,
      carrier,
      service_level: text(formData.get("service_level")) || null,
      tracking_number: tracking || null,
      status,
      label_status: tracking ? "ready" : "needed",
    })
    .select("id")
    .single();
  if (error || !shipment) {
    if (error?.code === "23505") return { error: "That tracking number is already on a shipment for this carrier." };
    return { error: error?.message ?? "The shipment could not be saved." };
  }
  const { error: internalError } = await supabase.from("shipment_internal").insert({
    shipment_id: shipment.id,
    notes: text(formData.get("notes")) || null,
    quoted_cost: quoted,
    actual_cost: actual,
  });
  if (internalError) return { error: `Shipment saved, but notes and costs were not: ${internalError.message}` };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "shipment",
    message: `Shipment added: ${carrier}${tracking ? ` ${tracking}` : ""}`,
    shop_visible: false,
  });
  return done(woId, "Shipment added.");
}

/**
 * Removes a shipment leg added by mistake. Only while it has no active label (a tracking
 * number typed by hand is fine) and the order is not invoiced: public.cds_remove_shipment
 * checks this under a lock, deletes the leg and logs it (20261118040000_remove_shipment_rpc.sql,
 * 20261119100000_remove_shipment_hand_tracking.sql). Its notes, costs and tracking events go
 * with it (cascade); voided labels on it too.
 */
export async function removeShipment(woId: string, shipmentId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(shipmentId)) return { error: "Shipment not found." };
  const supabase = await createClient();
  const why = await removeShipmentRow(supabase, woId, shipmentId);
  return why ? { error: why } : done(woId, "Shipment removed.");
}

/** Runs cds_remove_shipment; the reason it was refused, or null when the leg is gone. */
async function removeShipmentRow(supabase: Awaited<ReturnType<typeof createClient>>, woId: string, shipmentId: string): Promise<string | null> {
  const { error } = await supabase.rpc("cds_remove_shipment", { p_work_order: woId, p_shipment: shipmentId });
  if (!error) return null;
  // Raised by the function: written for users.
  if (error.code === "P0001" || error.code === "P0002") return error.message;
  return "The shipment could not be removed. Try again.";
}

/**
 * "Void label and remove" (Sarah, CDS, 2026-11-18: a label made by mistake). Voids the leg's
 * label in use through the usual void path (ShipStation, then cds_void_shipment_label; refused
 * while a carrier pickup is booked), then removes the leg. When the void fails nothing is
 * removed. An invoiced order is refused before anything is voided.
 */
export async function voidLabelAndRemoveShipment(woId: string, shipmentId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(shipmentId)) return { error: "Shipment not found." };
  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  if (order.invoiced) return { error: "Shipments cannot be removed after the order is invoiced." };

  const { data: label, error } = await supabase
    .from("shipment_labels")
    .select("id")
    .eq("shipment_id", shipmentId)
    .eq("work_order_id", woId)
    .eq("status", "active")
    .maybeSingle();
  if (error) return { error: "The shipment could not be read. Try again." };

  if (label) {
    // Loaded here, not at the top: the ShipStation module needs the server environment when it loads.
    const { voidLabel } = await import("@/lib/shipstation/labels");
    const voided = await voidLabel(supabase, label.id as string);
    revalidatePath("/cds/shipping");
    if (!voided.ok) {
      revalidatePath(`/cds/work-orders/${woId}`);
      return { error: `${voided.error} The shipment was not removed.` };
    }
  }
  const why = await removeShipmentRow(supabase, woId, shipmentId);
  if (why) {
    revalidatePath(`/cds/work-orders/${woId}`);
    return { error: label ? `The label was voided, but the shipment was not removed: ${why}` : why };
  }
  revalidatePath("/cds/shipping");
  return done(woId, label ? "Label voided and shipment removed." : "Shipment removed.");
}

export async function addLine(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const item = text(formData.get("catalog_item_id"));
  const qty = Number(text(formData.get("qty")));
  if (!isUuid(item)) return { error: "Choose a catalog item." };
  if (!Number.isFinite(qty) || qty <= 0) return { error: "Quantity must be more than zero." };
  // In-house orders only (the field is shown there): what CDS paid for one, typed by CDS.
  const costText = text(formData.get("cds_cost"));
  const cost = costText === "" ? null : Number(costText);
  if (cost !== null && (!Number.isFinite(cost) || cost < 0)) return { error: "CDS cost must be a number of zero or more." };

  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  const { status } = order;
  if (order.invoiced) return { error: "Lines cannot change once the order is invoiced." };
  // After completion CDS corrects the shop's lines (kits for loose parts) until the shop's bill exists.
  if (linesLocked(status, order.invoiced, order.billed)) {
    return { error: status === "cancelled" ? "Lines cannot change once the order is cancelled." : "Lines cannot change once the shop's bill is in QuickBooks." };
  }

  const { error } = await supabase.from("work_order_lines").insert({
    work_order_id: woId,
    catalog_item_id: item,
    qty,
    origin: "cds_order",
    ...(cost !== null ? { shop_unit_rate: Math.round(cost * 100) / 100 } : {}),
  });
  // An item with no price yet is added without one: the line shows "No price" until the fleet
  // or customer price is set (20261117010000_work_order_without_price.sql).
  if (error) return { error: error.message };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "line_added",
    message: "CDS added a line",
    shop_visible: !REVIEW_STATUSES.includes(status),
  });
  return done(woId, "Line added.");
}

export async function removeLine(woId: string, lineId: string): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId) || !isUuid(lineId)) return { error: "Line not found." };
  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  const { status } = order;
  if (order.invoiced) return { error: "Lines cannot change once the order is invoiced." };
  // After completion CDS corrects the shop's lines (kits for loose parts) until the shop's bill exists.
  if (linesLocked(status, order.invoiced, order.billed)) {
    return { error: status === "cancelled" ? "Lines cannot change once the order is cancelled." : "Lines cannot change once the shop's bill is in QuickBooks." };
  }

  const { data, error } = await supabase
    .from("work_order_lines")
    .delete()
    .eq("id", lineId)
    .eq("work_order_id", woId)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Line not found." };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "line_removed",
    message: "CDS removed a line",
    shop_visible: !REVIEW_STATUSES.includes(status),
  });
  return done(woId, "Line removed.");
}

/**
 * CDS opened the work order: clears its "New from shop" flag (20261111040000_shop_updates.sql).
 * Called from the browser once the page is shown (MarkSeen), never while rendering, so a link
 * prefetch does not clear it. Nothing to revalidate: the page itself does not show the flag.
 */
export async function markWorkOrderSeen(woId: string): Promise<void> {
  await requireCds();
  if (!isUuid(woId)) return;
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_mark_work_order_seen", { p_work_order: woId });
  if (error) console.error(`New from shop flag not cleared for work order ${woId}: ${error.message}`);
}

/**
 * Switches "Question Pending" on (with an optional note of what the question is) or off
 * (20261111070000_question_pending.sql). It never changes the order's status; the database
 * function writes the audit_log row.
 */
export async function setQuestionPending(woId: string, pending: boolean, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const parsed = pending ? questionNote(formData.get("question_note")) : { note: null };
  if ("error" in parsed) return { error: parsed.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_question_pending", {
    p_work_order: woId,
    p_pending: pending,
    p_note: parsed.note,
  });
  if (error) return { error: error.message };
  return done(woId, pending ? "Marked Question Pending." : "Question Pending cleared.");
}

/**
 * Sets or clears the CDS-only internal status (@/lib/internal-status). It never changes the
 * order's status; shops never see it (work_order_internal) nor the event logged for it.
 */
export async function setInternalStatus(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const parsed = parseInternalStatus(formData.get("internal_status"));
  if ("error" in parsed) return { error: parsed.error };
  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_order_internal")
    .select("internal_status")
    .eq("work_order_id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  const label = parsed.value ? INTERNAL_STATUS_LABEL[parsed.value] : null;
  if ((current.internal_status ?? null) === parsed.value) return { ok: label ? `Internal status is ${label}.` : "Internal status is blank.", at: Date.now() };

  const { data, error } = await supabase
    .from("work_order_internal")
    .update({ internal_status: parsed.value })
    .eq("work_order_id", woId)
    .select("work_order_id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Work order not found." };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "internal_status",
    message: label ? `Internal status set to ${label}` : "Internal status cleared",
    shop_visible: false,
  });
  return done(woId, label ? `Internal status set to ${label}.` : "Internal status cleared.");
}

/**
 * "Shipping credit from shop" (CDS only, work_order_internal.shop_shipping_credit): off, the
 * order gets no $15 per part shipping deduction on the shop's bill. The database refuses the
 * change once the shop's bill is in QuickBooks or while it is being created
 * (20261119210000_shop_shipping_credit_toggle.sql).
 */
export async function setShopShippingCredit(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const on = formData.get("shop_shipping_credit") === "on";
  const supabase = await createClient();
  const { data: current, error: readError } = await supabase
    .from("work_order_internal")
    .select("shop_shipping_credit")
    .eq("work_order_id", woId)
    .maybeSingle();
  if (readError) return { error: "The work order could not be read. Try again." };
  if (!current) return { error: "Work order not found." };
  const state = on ? "on" : "off";
  if (current.shop_shipping_credit === on) return { ok: `Shipping credit from shop is ${state}.`, at: Date.now() };

  const { data, error } = await supabase
    .from("work_order_internal")
    .update({ shop_shipping_credit: on })
    .eq("work_order_id", woId)
    .select("work_order_id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Work order not found." };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "edit",
    message: `Shipping credit from shop turned ${state}`,
    shop_visible: false,
  });
  return done(woId, `Shipping credit from shop turned ${state}.`);
}

/** A note the assigned shop sees too (work_order_notes); not the CDS-only internal notes. */
export async function addNote(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const note = noteBody(formData.get("body"));
  if ("error" in note) return { error: note.error };
  const supabase = await createClient();
  const { error } = await supabase
    .from("work_order_notes")
    .insert({ work_order_id: woId, author_id: profile.id, body: note.body });
  if (error) return { error: error.message };
  emailShopAfter(woId);
  return done(woId, "Note added.");
}

export async function deleteNote(woId: string, noteId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(noteId)) return { error: "Note not found." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("work_order_notes")
    .delete()
    .eq("id", noteId)
    .eq("work_order_id", woId)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Note not found." };
  return done(woId, "Note deleted.");
}

/** A CDS-only internal note (work_order_internal_notes); shops never see these. */
export async function addInternalNote(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const note = noteBody(formData.get("body"));
  if ("error" in note) return { error: note.error };
  const supabase = await createClient();
  const { error } = await supabase
    .from("work_order_internal_notes")
    .insert({ work_order_id: woId, author_id: profile.id, body: note.body });
  if (error) return { error: error.message };
  return done(woId, "Internal note added.");
}

export async function deleteInternalNote(woId: string, noteId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(noteId)) return { error: "Note not found." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("work_order_internal_notes")
    .delete()
    .eq("id", noteId)
    .eq("work_order_id", woId)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "Note not found." };
  return done(woId, "Internal note deleted.");
}

// ---------------------------------------------------------------- files
//
// CDS adds photos and files the same way shops do (lib/attachments, lib/attachment-storage):
// prepareCdsUpload returns a one-time signed upload URL token, the browser uploads, then
// registerCdsUpload checks the real size and type and records the file with CDS's own
// client (RLS: CDS only). CDS files keep no shop stamp, so whichever shop has the order
// sees them while "Shop can see" is ticked.

async function checkCdsUploadTarget(workOrderId: string, meta: UploadMeta): Promise<string | null> {
  if (!isUuid(workOrderId)) return "Work order not found";
  const badMeta = checkMeta(meta);
  if (badMeta) return badMeta;
  if (meta.componentId !== null && !isUuid(meta.componentId)) return "Component not found";
  const supabase = await createClient();
  const { data: wo } = await supabase.from("work_orders").select("id").eq("id", workOrderId).maybeSingle();
  if (!wo) return "Work order not found";
  if (meta.componentId) {
    const { data: comp } = await supabase
      .from("work_order_components")
      .select("id")
      .eq("id", meta.componentId)
      .eq("work_order_id", workOrderId)
      .maybeSingle();
    if (!comp) return "Component not found";
  }
  return null;
}

export async function prepareCdsUpload(workOrderId: string, meta: UploadMeta, file: DeclaredFile): Promise<PrepareResult> {
  await requireCds();
  const name = String(file?.name ?? "");
  const bad = checkFile(name || "File", String(file?.type ?? ""), Number(file?.size));
  if (bad) return { error: bad };
  const targetError = await checkCdsUploadTarget(workOrderId, meta);
  if (targetError) return { error: targetError };
  return signedUploadTarget(workOrderId, name);
}

export async function registerCdsUpload(
  workOrderId: string,
  meta: UploadMeta,
  path: string,
  fileName: string,
): Promise<ActionState> {
  const profile = await requireCds();
  const label = String(fileName ?? "").slice(0, 200) || "File";
  if (!isUploadPathFor(workOrderId, path)) return { error: `${label} could not be saved.` };

  const discard = async (message: string): Promise<ActionState> => {
    await discardUnrecorded(path);
    return { error: message };
  };

  const targetError = await checkCdsUploadTarget(workOrderId, meta);
  if (targetError) return discard(targetError);

  const stored = await storedObject(path);
  if (!stored) return { error: `${label} did not finish uploading. Try again.` };
  const bad = checkFile(label, stored.type, stored.size);
  if (bad) return discard(bad);

  const supabase = await createClient();
  const { error } = await supabase.from("attachments").insert({
    work_order_id: workOrderId,
    component_id: meta.componentId,
    category: meta.category,
    storage_path: path,
    file_name: label,
    mime_type: stored.type,
    size_bytes: stored.size,
    note: storedNote(meta.note),
    uploaded_by: profile.id,
    shop_visible: meta.shopVisible ?? true,
  });
  if (error) {
    // A repeated register for the same path is already recorded: do not delete the file.
    if (error.code === "23505") return done(workOrderId, "File added.");
    return discard(`${label} could not be saved. Try again.`);
  }
  return done(workOrderId, "File added.");
}

export async function setAttachmentShopVisible(woId: string, attachmentId: string, visible: boolean): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(attachmentId) || typeof visible !== "boolean") return { error: "File not found." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("attachments")
    .update({ shop_visible: visible })
    .eq("id", attachmentId)
    .eq("work_order_id", woId)
    .select("id");
  if (error) return { error: error.message };
  if (!data?.length) return { error: "File not found." };
  return done(woId, visible ? "The shop can now see this file." : "This file is now CDS only.");
}

/**
 * Removes any file on the order, CDS's or a shop's (public.cds_remove_attachment writes the
 * history line), then its stored object.
 */
export async function removeCdsAttachment(woId: string, attachmentId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(attachmentId)) return { error: "File not found." };
  const supabase = await createClient();
  const { data: path, error } = await supabase.rpc("cds_remove_attachment", { p_work_order: woId, p_attachment: attachmentId });
  if (error) return { error: error.message };
  // The record is gone first, so a failed removal leaves only an unreachable object.
  const paths = storagePathsToRemove(woId, [typeof path === "string" ? path : null], []);
  if (paths.length) await supabase.storage.from(ATTACHMENT_BUCKET).remove(paths);
  return done(woId, "File removed.");
}

/** Misc. hardware and other items priced per line: the amount from the shop's invoice, billed as is. */
export async function addPassThroughLine(woId: string, itemId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(itemId)) return { error: "Work order not found." };
  const input = passThroughInput(text(formData.get("description")), text(formData.get("amount")));
  if (!input.ok) return { error: input.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_add_pass_through_line", {
    p_work_order: woId,
    p_catalog_item: itemId,
    p_description: input.description,
    p_amount: input.amount,
  });
  if (error) return { error: error.message };
  return done(woId, "Line added at the amount on the shop's invoice.");
}

/**
 * An item priced on the order (reconditioned and new filters): the customer price CDS quoted,
 * and the shop rate when known (else TBD, entered later on the line).
 */
export async function addPricedLine(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  const itemId = text(formData.get("catalog_item_id"));
  if (!isUuid(woId)) return { error: "Work order not found." };
  if (!isUuid(itemId)) return { error: "Choose an item." };
  const input = pricedLineInput(text(formData.get("description")), text(formData.get("amount")), text(formData.get("shop_rate")));
  if (!input.ok) return { error: input.error };
  const supabase = await createClient();
  const { data: lineId, error } = await supabase.rpc("cds_add_pass_through_line", {
    p_work_order: woId,
    p_catalog_item: itemId,
    p_description: input.description,
    p_amount: input.amount,
  });
  if (error) return { error: error.message };
  if (input.shopRate !== null) {
    const rate = await supabase.rpc("cds_set_line_shop_rate", { p_line: lineId as string, p_amount: input.shopRate });
    if (rate.error) {
      revalidatePath(`/cds/work-orders/${woId}`);
      return { error: `Line added, but the shop rate was not saved: ${rate.error.message}` };
    }
  }
  const later = [input.amount === null ? "customer price" : "", input.shopRate === null ? "shop rate" : ""].filter(Boolean);
  return done(woId, later.length ? `Line added. Enter the ${later.join(" and ")} on the line when it is known.` : "Line added.");
}

/** The customer price of a line priced on the order (added without one, or corrected). */
export async function setLinePrice(woId: string, lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(lineId)) return { error: "Line not found." };
  const input = customerPriceInput(text(formData.get("amount")));
  if (!input.ok) return { error: input.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_line_price", { p_line: lineId, p_amount: input.amount });
  if (error) return { error: error.message };
  return done(woId, "Customer price saved.");
}

/** The shop rate of a line whose rate is TBD (or that CDS entered before). */
export async function setLineShopRate(woId: string, lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(lineId)) return { error: "Line not found." };
  const input = shopRateInput(text(formData.get("amount")));
  if (!input.ok) return { error: input.error };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_line_shop_rate", { p_line: lineId, p_amount: input.amount });
  if (error) return { error: error.message };
  return done(woId, "Shop rate saved.");
}

/** The description of a labor line, printed on the invoice line (empty clears it). */
export async function setLineDescription(woId: string, lineId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(lineId)) return { error: "Line not found." };
  const input = lineDescriptionInput(text(formData.get("description")));
  if (!input.ok) return { error: input.error };
  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  const { data: line } = await supabase
    .from("work_order_lines")
    .select("id, catalog_items(category)")
    .eq("id", lineId)
    .eq("work_order_id", woId)
    .maybeSingle();
  if (!line) return { error: "Line not found." };
  const item = Array.isArray(line.catalog_items) ? line.catalog_items[0] : line.catalog_items;
  if (!canEditLineDescription((item as { category?: string } | null)?.category, order.status, order.invoiced)) {
    return { error: "This description cannot change: only labor lines, and not once the order is invoiced or cancelled." };
  }
  const { error } = await supabase
    .from("work_order_lines")
    .update({ description: input.description })
    .eq("id", lineId)
    .eq("work_order_id", woId);
  if (error) return { error: error.message };
  return done(woId, input.description ? "Description saved." : "Description cleared.");
}

export async function removePassThroughLine(woId: string, lineId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(lineId)) return { error: "Line not found." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_remove_pass_through_line", { p_line: lineId });
  if (error) return { error: error.message };
  return done(woId, "Line removed.");
}

export async function decideAuthorization(
  woId: string,
  requestId: string,
  approve: boolean,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId) || !isUuid(requestId)) return { error: "Request not found." };
  const approvedBy = text(formData.get("customer_approved_by"));
  if (approve && !approvedBy) return { error: "Record who at the customer approved the extra work." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_decide_authorization", {
    p_request: requestId,
    p_approve: approve,
    p_decision_note: text(formData.get("decision_note")) || null,
    p_customer_approved_by: approve ? approvedBy : null,
  });
  if (error) return { error: error.message };
  emailShopAfter(woId);
  return done(woId, approve ? "Extra work approved and added to the order." : "Extra work declined.");
}

export async function setStatus(woId: string, status: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  if (!CDS_STATUS_MOVES.includes(status)) return { error: "That status change is not available here." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("cds_set_status", {
    p_work_order: woId,
    p_status: status,
    p_note: text(formData.get("note")) || null,
  });
  if (error) return { error: error.message };
  return done(woId, "Status updated.");
}

export async function updateTax(woId: string, _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const rate = Number(text(formData.get("tax_rate")) || "0");
  if (!Number.isFinite(rate) || rate < 0 || rate >= 100) return { error: "Tax rate must be a percentage between 0 and 100." };
  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  if (order.invoiced) return { error: "Tax cannot change after the order is invoiced." };
  const { error } = await supabase
    .from("work_order_internal")
    .update({
      tax_rate: Math.round(rate * 1000) / 1000,
      tax_parts: formData.get("tax_parts") === "on",
      tax_labor: formData.get("tax_labor") === "on",
      tax_shipping: formData.get("tax_shipping") === "on",
      tax_source: "manual",
    })
    .eq("work_order_id", woId);
  if (error) return { error: error.message };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "tax",
    message: `Tax settings changed: ${rate}%`,
    shop_visible: false,
  });
  return done(woId, "Tax settings saved.");
}

/**
 * The shipping charge for the customer invoice's Shipping box (public.work_order_customer_shipping):
 * "set" stores the amount CDS typed for this order (0 = no shipping), "auto" goes back to the
 * automatic amount. Not once the order is invoiced or has a QuickBooks invoice; the database
 * refuses too, and while the invoice is being created.
 */
export async function updateCustomerShipping(woId: string, mode: "set" | "auto", _prev: ActionState, formData: FormData): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  let override: number | null = null;
  if (mode === "set") {
    const parsed = parseShippingOverride(text(formData.get("amount")));
    if (!parsed.ok) return { error: parsed.error };
    override = parsed.amount;
  }
  const supabase = await createClient();
  const order = await orderState(supabase, woId);
  if (!order) return { error: "Work order not found." };
  if (order.invoiced) return { error: "The shipping charge cannot change after the order is invoiced." };
  const { error } = await supabase.from("work_order_internal").update({ customer_shipping_override: override }).eq("work_order_id", woId);
  if (error) return { error: error.message };
  await supabase.from("work_order_events").insert({
    work_order_id: woId,
    actor_id: profile.id,
    event_type: "invoice",
    message: override === null ? "Customer shipping charge set back to automatic" : `Customer shipping charge set to ${money(override)}`,
    shop_visible: false,
  });
  return done(woId, override === null ? "Shipping charge is automatic again." : "Shipping charge saved.");
}

// ---------------------------------------------------------------- QuickBooks invoice

type Supabase = Awaited<ReturnType<typeof createClient>>;

async function logSync(
  supabase: Supabase,
  woId: string,
  status: "ok" | "rejected" | "error",
  externalId: string | null,
  /** The failure, or on an 'ok' row the note from createdNote. */
  error: string | null,
) {
  await recordSync(supabase, {
    system: "quickbooks",
    entity: "invoice",
    entity_id: woId,
    external_id: externalId,
    direction: "push",
    status,
    error: error ? error.slice(0, 2000) : null,
  });
}

/**
 * Creates the customer invoice in QuickBooks and records it on the work order. Any time except
 * on a cancelled or invoiced order (@/lib/invoice-lock): a done order moves to Invoiced; an
 * order the shop is still working on keeps its status and moves to Invoiced on completion.
 *
 * Never creates a second invoice for a work order:
 *   * nothing is sent once the order has a QuickBooks invoice, is invoiced or is cancelled;
 *   * the order's invoice is claimed in the database before QuickBooks is called
 *     (@/lib/qbo/invoice-claim): one request at a time, and while it runs, and until
 *     QuickBooks has answered clearly, the invoice details (lines, prices, customer, PO, tax)
 *     cannot change;
 *   * the request carries Intuit's requestid, kept on the claim (the work order id), so a
 *     retry after a timeout, a lost response or a failed portal update gets the original
 *     invoice back instead of a new one. Only after QuickBooks has refused a request outright
 *     (HTTP 4xx, so nothing was created) does the next attempt use a new id ("<id>-r<n>"),
 *     because QuickBooks would otherwise answer the corrected request with the stored refusal.
 */
export async function createQuickBooksInvoice(woId: string): Promise<ActionState> {
  const profile = await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const supabase = await createClient();

  let invoice;
  try {
    invoice = await loadInvoice(supabase, woId);
  } catch {
    return { error: "The work order could not be read. Try again." };
  }
  if (!invoice) return { error: "Work order not found." };
  if (invoice.qbInvoiceId) {
    return { error: `This work order already has QuickBooks invoice ${invoice.qbInvoiceNumber ?? invoice.qbInvoiceId}.` };
  }
  const blocked = invoiceBlockReason(invoice.status, null);
  if (invoice.combined) {
    if (blocked) return { error: blocked };
    return createLinkedInvoice(supabase, profile.id, woId, invoice, invoice.combined);
  }
  if (invoice.pendingQb && blocked) return recordPendingInvoice(supabase, woId, invoice.status, invoice.pendingQb, null, null);
  if (blocked) return { error: blocked };
  if (!invoice.pendingQb && !invoice.result.ok) return { error: `Fix these first: ${invoice.result.problems.join(" ")}` };
  const readSnapshot = invoice.result.ok ? invoiceSnapshot(invoice.result) : null;

  const claimed = await claimInvoice(supabase, woId, readSnapshot);
  if (!claimed.ok) return { error: claimed.error };
  const claim = claimed.claim;
  if (claim.state === "created") {
    // QuickBooks created the invoice; it is not recorded yet.
    const pending = invoice.pendingQb?.id === claim.qbInvoiceId ? invoice.pendingQb : { id: claim.qbInvoiceId, number: null, at: "" };
    return recordPendingInvoice(supabase, woId, invoice.status, pending, claim.snapshot, readSnapshot);
  }
  if (invoice.pendingQb) {
    // Created before invoices were claimed: lock it on the claim, then record it.
    await finishInvoice(supabase, woId, claim.claimId, "created", invoice.pendingQb.id);
    return recordPendingInvoice(supabase, woId, invoice.status, invoice.pendingQb, claim.snapshot, readSnapshot);
  }

  // Read again under the claim: from now on the details cannot change, so what is sent is
  // what the order says.
  let current;
  try {
    current = await loadInvoice(supabase, woId);
  } catch {
    current = null;
  }
  const currentSnapshot = current?.result.ok ? invoiceSnapshot(current.result) : null;
  if (!current || !current.result.ok || currentSnapshot !== readSnapshot) {
    await finishInvoice(supabase, woId, claim.claimId, "not_sent");
    return { error: "The work order changed while the invoice was being prepared. Click Create QuickBooks invoice again." };
  }
  const { payload, itemText } = current.result;
  const requestId = claim.requestId;
  // An earlier request with this id that QuickBooks did not confirm was built from other
  // details: QuickBooks returns that invoice if it made one.
  const changedSince = claim.snapshot !== null && claim.snapshot !== currentSnapshot;

  const sent = await sendInvoice(supabase, payload, itemText, current.target, current.affiliateId, requestId);
  if (!sent.ok) {
    await finishInvoice(supabase, woId, claim.claimId, sent.outcome);
    if (!sent.log) return { error: sent.error };
    await logSync(supabase, woId, sent.log.status, null, sent.log.message);
    return { error: sent.error };
  }
  const { created, resolved, shopClass, cachedSub, parentId } = sent;
  const affiliateId = current.affiliateId;

  // Recorded before the work order is marked, so a failed update leaves the invoice findable
  // (see @/lib/qbo/pending and the claim) and the next click records it instead of sending a
  // new one.
  const name = created.DocNumber ?? created.Id;
  const billed = resolved.subCustomer ? [`Billed to ${resolved.subCustomer.name}.`] : [];
  const notes = [...billed, ...resolved.notes];
  await logSync(supabase, woId, "ok", created.Id, createdNote(created.DocNumber, notes));
  await finishInvoice(supabase, woId, claim.claimId, "created", created.Id);
  if (resolved.subCustomer && resolved.subCustomer.id !== cachedSub) {
    await saveSubCustomer(supabase, current.target.locationId, parentId, resolved.subCustomer);
  }
  if (shopClass && affiliateId) await saveShopClass(supabase, affiliateId, shopClass, profile.id);
  // The tax and total QuickBooks calculated (Automated Sales Tax, from the ship-to address):
  // the work order page shows these once the invoice exists.
  const amounts = qbInvoiceAmounts(created);
  const { error } = await supabase.rpc("cds_mark_invoiced", {
    p_work_order: woId,
    p_qb_invoice_id: created.Id,
    p_qb_invoice_number: created.DocNumber ?? null,
    p_qb_tax_total: amounts.taxTotal,
    p_qb_total: amounts.total,
  });
  if (error) {
    await logSync(supabase, woId, "error", created.Id, `Invoice created in QuickBooks, portal not updated: ${error.message}`);
    return {
      error: `QuickBooks invoice ${name} was created, but the work order could not be updated (${error.message}). Click again to finish; no second invoice is created.`,
    };
  }
  return done(
    woId,
    [`QuickBooks invoice ${name} created.`, invoicedOutcome(current.status), ...notes, ...(changedSince ? [changedSinceNote(name)] : [])].join(" "),
  );
}

type SendResult =
  | { ok: true; created: CreatedInvoice; resolved: ResolvedInvoice; shopClass: ShopClass | null; cachedSub: string | null; parentId: string }
  | {
      ok: false;
      /** How the claim ends (@/lib/qbo/invoice-claim finishInvoice). */
      outcome: "refused" | "unconfirmed" | "not_sent";
      /** The integration_sync row to log, or null (a settings problem). */
      log: { status: "rejected" | "error"; message: string } | null;
      error: string;
    };

/**
 * Sends the invoice to QuickBooks with the claim's request id. The site's sub-customer, the
 * custom fields and the items' own descriptions are looked up in QuickBooks first (see
 * @/lib/qbo/invoice-qbo); what is not found is left out with a note, never an error. A shop
 * without a Class row gets its "CDS <city>" class picked from QuickBooks (see
 * @/lib/qbo/shop-class); no match or a failed lookup sends the invoice without a class.
 */
async function sendInvoice(
  supabase: Supabase,
  payload: QboInvoicePayload,
  itemText: ItemTextLine[],
  target: InvoiceTarget,
  affiliateId: string | null,
  requestId: string,
): Promise<SendResult> {
  const parentId = payload.CustomerRef.value;
  const cachedSub = await cachedSubCustomer(supabase, target.locationId, parentId);
  let sent = false;
  const send = async (api: Awaited<ReturnType<typeof qboApi>>) => {
    const cls = !payload.ClassRef && affiliateId ? await findShopClass(supabase, () => listClasses(api), affiliateId) : null;
    const withClass = cls ? { ...payload, ClassRef: { value: cls.id } } : payload;
    const r = await resolveInvoiceQbo(qboLookups(api), withClass, target, cachedSub, itemText);
    sent = true;
    return { resolved: r, created: await createInvoice(api, r.payload, requestId), shopClass: cls };
  };
  try {
    let api = await qboApi();
    try {
      return { ok: true, ...(await send(api)), cachedSub, parentId };
    } catch (e) {
      if (!(e instanceof QboError && e.unauthorized)) throw e;
      // The access token was revoked or expired early: refresh once and send the same request.
      api = await qboApi({ forceRefresh: true });
      return { ok: true, ...(await send(api)), cachedSub, parentId };
    }
  } catch (e) {
    const qbo = e instanceof QboError ? e : null;
    const message = e instanceof Error ? e.message : "unknown error";
    // Refused: nothing was created. Not called, or not signed in: nothing reached QuickBooks.
    // Otherwise QuickBooks may have created it: the next attempt asks again with the same id.
    const outcome = qbo?.rejected ? "refused" : !sent || qbo?.faultType === "Config" || qbo?.unauthorized ? "not_sent" : "unconfirmed";
    if (qbo?.faultType === "Config") return { ok: false, outcome, log: null, error: message };
    // An invoice with a shipping charge for a company that does not allow shipping: stopped
    // before sending (@/lib/qbo/invoice-qbo), or refused by QuickBooks because of it.
    if (e instanceof ShippingNotAllowedError || e instanceof GesiShippingItemError) return { ok: false, outcome: "not_sent", log: null, error: e.message };
    const shipping = qbo?.rejected ? shippingRefusalMessage(message, payload) : null;
    return {
      ok: false,
      outcome,
      log: { status: qbo?.rejected ? "rejected" : "error", message: `${message}${qbo?.intuitTid ? ` (intuit_tid ${qbo.intuitTid})` : ""}` },
      error: shipping
        ? shipping
        : qbo?.rejected
        ? `QuickBooks refused the invoice: ${message}`
        : `QuickBooks did not confirm the invoice (${message}). Try again: a retry never creates a second invoice.`,
    };
  }
}

/**
 * QuickBooks already created an invoice for this order but the work order was not marked
 * (see @/lib/qbo/pending). Records that invoice; never sends a new one. claimedSnapshot is the
 * fingerprint of the details it was created from (@/lib/qbo/invoice-claim) and currentSnapshot
 * the order's now: when they differ (or the order no longer builds an invoice) it is still
 * recorded, since it exists in QuickBooks, and staff are told to check it there.
 */
async function recordPendingInvoice(
  supabase: Supabase,
  woId: string,
  status: string,
  pending: PendingQbInvoice,
  claimedSnapshot: string | null,
  currentSnapshot: string | null,
): Promise<ActionState> {
  const name = pending.number ?? `id ${pending.id}`;
  if (invoiceBlockReason(status, null)) {
    return {
      error: `QuickBooks invoice ${name} was created for this work order but is not recorded on it, and the order is now ${status === "cancelled" ? "cancelled" : "invoiced"}. Check the invoice in QuickBooks and void it there if it should not exist.`,
    };
  }
  const changed = claimedSnapshot !== null && claimedSnapshot !== currentSnapshot;
  const amounts = await readInvoiceAmounts(pending.id);
  const { error } = await supabase.rpc("cds_mark_invoiced", {
    p_work_order: woId,
    p_qb_invoice_id: pending.id,
    p_qb_invoice_number: pending.number,
    p_qb_tax_total: amounts.taxTotal,
    p_qb_total: amounts.total,
  });
  if (error) {
    await logSync(supabase, woId, "error", pending.id, `Invoice created in QuickBooks, portal not updated: ${error.message}`);
    return {
      error: `QuickBooks invoice ${name} exists, but the work order could not be updated (${error.message}). Click again to finish; no second invoice is created.`,
    };
  }
  return done(
    woId,
    [`QuickBooks invoice ${name} (created earlier) is now recorded.`, invoicedOutcome(status), ...(changed ? [changedSinceNote(pending.number ?? pending.id)] : [])].join(" "),
  );
}

/**
 * The tax and total of an invoice created earlier, read from QuickBooks. Best effort: when
 * QuickBooks cannot be reached the invoice is still recorded, without the amounts.
 */
async function readInvoiceAmounts(id: string): Promise<QbInvoiceAmounts> {
  try {
    return qbInvoiceAmounts(await getInvoice(await qboApi(), id));
  } catch {
    return { taxTotal: null, total: null };
  }
}

// ---------------------------------------------------------------- one invoice for two linked work orders

/** "WO-104101 and WO-104102" */
function bothLabels(c: CombinedInvoice): string {
  return c.orders.map((o) => woLabel(o.woNumber)).join(" and ");
}

/** What happens to each work order's status, as invoicedOutcome says for one. */
function linkedOutcome(c: CombinedInvoice): string {
  return c.orders
    .map((o) => (movesToInvoiced(o.status) ? `${woLabel(o.woNumber)} is now Invoiced.` : `${woLabel(o.woNumber)} moves to Invoiced when the shop completes the job.`))
    .join(" ");
}

function doneLinked(c: CombinedInvoice, woId: string, ok: string): ActionState {
  for (const o of c.orders) if (o.id !== woId) revalidatePath(`/cds/work-orders/${o.id}`);
  return done(woId, ok);
}

/**
 * One order across 2 shops (CDS, 2026-11-17, milestone M4): ONE customer invoice in QuickBooks
 * for two linked work orders (@/lib/qbo/invoice-combined), created from either page, recorded
 * on both (public.cds_mark_invoiced_linked). The same safeguards as for one work order: the
 * claim is taken first (on the first work order, naming the other one, so the two pages share
 * one claim and one request id), the inputs of both are locked while it is open, the invoice
 * is built again under the claim, and an invoice QuickBooks created is recorded instead of
 * sent again. Sync rows are logged on both work orders.
 */
async function createLinkedInvoice(
  supabase: Supabase,
  profileId: string,
  woId: string,
  invoice: InvoiceState,
  c: CombinedInvoice,
): Promise<ActionState> {
  if (!invoice.pendingQb && !invoice.result.ok) return { error: `Fix these first: ${invoice.result.problems.join(" ")}` };
  const readSnapshot = invoice.result.ok ? invoiceSnapshot(invoice.result) : null;
  const ids = c.orders.map((o) => o.id);
  const logAll = (status: "ok" | "rejected" | "error", externalId: string | null, note: string | null) =>
    Promise.all(ids.map((id) => logSync(supabase, id, status, externalId, note)));

  const claimed = await claimInvoice(supabase, woId, readSnapshot, c.linkedId);
  if (!claimed.ok) return { error: claimed.error };
  const claim = claimed.claim;
  const owner = claim.ownerId;
  const linked = ids.find((id) => id !== owner) ?? c.linkedId;
  if (claim.state === "created") {
    const number = invoice.pendingQb?.id === claim.qbInvoiceId ? invoice.pendingQb.number : null;
    return recordLinkedInvoice(supabase, woId, c, owner, linked, { id: claim.qbInvoiceId, number }, claim.snapshot, readSnapshot);
  }

  // Read again under the claim: from now on the details of both cannot change.
  let current: InvoiceState | null;
  try {
    current = await loadInvoice(supabase, woId);
  } catch {
    current = null;
  }
  const currentSnapshot = current?.result.ok ? invoiceSnapshot(current.result) : null;
  if (!current || !current.result.ok || current.combined?.ownerId !== owner || currentSnapshot !== readSnapshot) {
    await finishInvoice(supabase, owner, claim.claimId, "not_sent");
    return { error: "The work orders changed while the invoice was being prepared. Click Create QuickBooks invoice again." };
  }
  const { payload, itemText } = current.result;
  const changedSince = claim.snapshot !== null && claim.snapshot !== currentSnapshot;

  const sent = await sendInvoice(supabase, payload, itemText, current.target, current.affiliateId, claim.requestId);
  if (!sent.ok) {
    await finishInvoice(supabase, owner, claim.claimId, sent.outcome);
    if (sent.log) await logAll(sent.log.status, null, sent.log.message);
    return { error: sent.error };
  }
  const { created, resolved, shopClass, cachedSub, parentId } = sent;

  // Recorded on both before the work orders are marked, so a failed update leaves the invoice
  // findable from either page, and the claim says created: the next click records it.
  const name = created.DocNumber ?? created.Id;
  const billed = resolved.subCustomer ? [`Billed to ${resolved.subCustomer.name}.`] : [];
  const notes = [...billed, ...resolved.notes];
  await logAll("ok", created.Id, createdNote(created.DocNumber, notes));
  await finishInvoice(supabase, owner, claim.claimId, "created", created.Id);
  if (resolved.subCustomer && resolved.subCustomer.id !== cachedSub) {
    await saveSubCustomer(supabase, current.target.locationId, parentId, resolved.subCustomer);
  }
  if (shopClass && current.affiliateId) await saveShopClass(supabase, current.affiliateId, shopClass, profileId);
  const amounts = qbInvoiceAmounts(created);
  const { error } = await supabase.rpc("cds_mark_invoiced_linked", {
    p_work_order: owner,
    p_linked: linked,
    p_qb_invoice_id: created.Id,
    p_qb_invoice_number: created.DocNumber ?? null,
    p_qb_tax_total: amounts.taxTotal,
    p_qb_total: amounts.total,
  });
  if (error) {
    await logAll("error", created.Id, `Invoice created in QuickBooks, portal not updated: ${error.message}`);
    return {
      error: `QuickBooks invoice ${name} was created, but ${bothLabels(c)} could not be updated (${error.message}). Click again to finish; no second invoice is created.`,
    };
  }
  return doneLinked(
    c,
    woId,
    [`QuickBooks invoice ${name} created for ${bothLabels(c)}.`, linkedOutcome(c), ...notes, ...(changedSince ? [changedSinceNote(name)] : [])].join(" "),
  );
}

/** The invoice QuickBooks created for both work orders, recorded on both; never sent again. */
async function recordLinkedInvoice(
  supabase: Supabase,
  woId: string,
  c: CombinedInvoice,
  owner: string,
  linked: string,
  pending: { id: string; number: string | null },
  claimedSnapshot: string | null,
  currentSnapshot: string | null,
): Promise<ActionState> {
  const changed = claimedSnapshot !== null && claimedSnapshot !== currentSnapshot;
  let number = pending.number;
  let amounts: QbInvoiceAmounts = { taxTotal: null, total: null };
  try {
    // Best effort: without QuickBooks the invoice is still recorded, without the amounts.
    const read = await getInvoice(await qboApi(), pending.id);
    amounts = qbInvoiceAmounts(read);
    number ??= read?.DocNumber ?? null;
  } catch {
    // keep the number known so far
  }
  const name = number ?? `id ${pending.id}`;
  const { error } = await supabase.rpc("cds_mark_invoiced_linked", {
    p_work_order: owner,
    p_linked: linked,
    p_qb_invoice_id: pending.id,
    p_qb_invoice_number: number,
    p_qb_tax_total: amounts.taxTotal,
    p_qb_total: amounts.total,
  });
  if (error) {
    await Promise.all(c.orders.map((o) => logSync(supabase, o.id, "error", pending.id, `Invoice created in QuickBooks, portal not updated: ${error.message}`)));
    return {
      error: `QuickBooks invoice ${name} exists, but ${bothLabels(c)} could not be updated (${error.message}). Click again to finish; no second invoice is created.`,
    };
  }
  return doneLinked(
    c,
    woId,
    [`QuickBooks invoice ${name} (created earlier) is now recorded on ${bothLabels(c)}.`, linkedOutcome(c), ...(changed ? [changedSinceNote(name)] : [])].join(" "),
  );
}

// ---------------------------------------------------------------- QuickBooks shop bill

/**
 * Retries the shop's bill in QuickBooks after a failure, once CDS approved it
 * (@/lib/qbo/bill-run). Never creates a second bill for a work order.
 */
export async function createQuickBooksBill(woId: string): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const r = await createShopBill(woId);
  revalidatePath(`/cds/work-orders/${woId}`);
  if (r.status === "created") return { ok: r.message, at: Date.now() };
  return { error: r.message };
}

/**
 * "Approve and send to QuickBooks" (Sarah, CDS, 2026-11-23): CDS approves the shop's bill it
 * checked (total = the amount it was shown, so a line changed meanwhile is approved only after
 * CDS looks again), then the bill is created as before. A QuickBooks failure keeps the
 * approval: Retry sends it again.
 */
export async function approveShopBill(woId: string, total: number): Promise<ActionState> {
  await requireCds();
  if (!isUuid(woId)) return { error: "Work order not found." };
  const supabase = await createClient();
  let loaded: Awaited<ReturnType<typeof loadBillInputs>>;
  try {
    loaded = await loadBillInputs(supabase, woId);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "The shop bill could not be read. Try again." };
  }
  if (!loaded) return { error: "Work order not found." };
  const state = billState(loaded.inputs, loaded.record);
  if (state.kind === "pending_approval") {
    if (cents(state.total) !== cents(total)) {
      revalidatePath(`/cds/work-orders/${woId}`);
      return { error: `The shop bill changed since this page was opened (now ${money(state.total)}). Check it and approve again.` };
    }
    const { error } = await supabase.rpc("cds_approve_shop_bill", { p_work_order: woId });
    if (error) return { error: error.message };
  } else if (state.kind !== "ready") {
    revalidatePath(`/cds/work-orders/${woId}`);
    return { error: state.kind === "blocked" ? `Fix these first: ${state.problems.join(" ")}` : "This shop bill cannot be approved now. Reload the page." };
  }
  const r = await createShopBill(woId);
  revalidatePath(`/cds/work-orders/${woId}`);
  if (r.status === "created") return { ok: r.message, at: Date.now() };
  return { error: `Approved. ${r.message}` };
}

type DeletedWorkOrder = {
  wo_number: number;
  qb_invoice_id: string | null;
  qb_invoice_number: string | null;
  storage_paths: string[] | null;
};

/**
 * Deletes the work order and everything on it (public.cds_delete_work_order), then its stored
 * files, and goes back to the work order list with a message. QuickBooks is not touched.
 */
export async function deleteWorkOrder(woId: string): Promise<ActionState> {
  const profile = await requireCds();
  // The database refuses too (cds_delete_work_order); this only answers sooner.
  if (!profile.can_delete_work_orders) return { error: DELETE_NOT_ALLOWED };
  if (!isUuid(woId)) return { error: "Work order not found." };
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("cds_delete_work_order", { p_work_order: woId });
  if (error) return { error: error.message };
  const deleted = data as DeletedWorkOrder;

  // The rows are gone first, so a failed removal leaves only unreachable objects.
  try {
    const bucket = supabase.storage.from(ATTACHMENT_BUCKET);
    const listed: string[] = [];
    for (const folder of [woId, `${woId}/labels`]) {
      const { data: objects } = await bucket.list(folder, { limit: 1000 });
      for (const o of objects ?? []) if (o.id && o.name !== "labels") listed.push(`${folder}/${o.name}`);
    }
    const paths = storagePathsToRemove(woId, deleted.storage_paths ?? [], listed);
    if (paths.length) {
      const { error: removeError } = await bucket.remove(paths);
      if (removeError) console.error(`Work order ${woId} deleted, files not removed: ${removeError.message}`);
    }
  } catch (e) {
    console.error(`Work order ${woId} deleted, files not removed: ${e instanceof Error ? e.message : String(e)}`);
  }

  revalidatePath("/cds");
  revalidatePath("/cds/shipping");
  revalidatePath("/cds/intake");
  redirect(deletedHref(deleted.wo_number, deleted.qb_invoice_number ?? deleted.qb_invoice_id));
}
