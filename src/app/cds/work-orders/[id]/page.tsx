import Link from "next/link";
import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { StatusBadge } from "@/components/StatusBadge";
import { ActionForm } from "@/components/cds-wo/ActionForm";
import { ActionMessageGroup } from "@/components/cds-wo/ActionMessageGroup";
import { FormSearchSelect } from "@/components/cds-wo/FormSearchSelect";
import { MarkSeen } from "@/components/cds-wo/MarkSeen";
import { WorkOrderPresence } from "@/components/cds-wo/WorkOrderPresence";
import { ShopEmailHistory } from "@/components/cds-wo/ShopEmailHistory";
import { ListInternalStatusSelect } from "@/components/cds-wo/ListRowEdits";
import { addShipmentHelp, defaultShipmentDirection, noShipmentsNotice } from "@/components/cds-wo/add-shipment";
import { shipmentRemoval, voidAndRemoveConfirm } from "@/components/cds-wo/remove-shipment";
import { QUESTION_NOTE_MAX } from "@/components/cds-wo/question-pending";
import type { LocationOption } from "@/components/cds-wo/NewWorkOrderForm";
import { OrderLocationFields } from "@/components/cds-wo/OrderLocationFields";
import { OrderLocationOnlyField } from "@/components/cds-wo/OrderLocationOnlyField";
import { linkedOrders, type LinkedOrder } from "@/components/cds-wo/linked-orders";
import { WO_INTERNAL_COLUMNS } from "@/components/cds-wo/work-order-internal";
import { loadPickerLocations } from "@/app/cds/work-orders/new/locations";
import styles from "@/components/cds-wo/cds-wo.module.css";
import type { SearchOption } from "@/components/SearchSelect";
import {
  canEditLineDescription,
  canEditPoOnly,
  canEditRequestTypeOnly,
  canEditFulfillmentOnly,
  canEditUnitOrLocationOnly,
  CUSTOMER_APPROVAL_LABEL,
  FULFILLMENT_AFTER_DISPATCH,
  dispatchShopDefault,
  isUuid,
  LABEL_STATUS_LABEL,
  linesLocked as linesLockedFor,
  one,
  LABELS_KEEP_OLD_ADDRESS_NOTE,
  PO_IN_QUICKBOOKS_NOTE,
  PRICE_SOURCE_LABEL,
  REQUEST_TYPE_LABEL,
  REVIEW_STATUSES,
  round2,
  TAX_CLASS_LABEL,
} from "@/components/cds-wo/util";
import { requireCds } from "@/lib/auth";
import { invoiceTaxView, orderTaxExempt, TAX_FROZEN_STATUSES, taxLabel, taxSummary, type TaxFlags } from "@/lib/tax";
import { invoiceLocked, movesToInvoiced } from "@/lib/invoice-lock";
import {
  ATTACHMENT_CATEGORY_LABEL,
  CATEGORY_LABEL,
  COMPONENT_RESULT_LABEL,
  dateTime,
  DIRECTION_LABEL,
  FULFILLMENT_LABEL,
  measurementText,
  money,
  SHIP_STATUS_LABEL,
  SHIPMENT_STATUS_LABEL,
  shipmentEta,
  shopPayableLabel,
  STATUS_LABEL,
  woLabel,
  type WoStatus,
  wrapCell,
} from "@/lib/format";
import { pickupEtaLabel } from "@/lib/pickup";
import { htmlToText } from "@/lib/intake/email";
import { EVENT_SELECT, historyActor } from "@/lib/history";
import { changeBaseline } from "@/lib/wo-presence";
import { internalNotesHistory, NOTE_MAX_LENGTH, ORDER_CREATED_NOTE_ID, type NoteView } from "@/lib/notes";
import { NotesList } from "@/components/WorkOrderNotes";
import { AttachmentForm } from "@/components/shop/AttachmentForm";
import { cdsRemoveConfirm, photoLeftFor, uploaderLabel } from "@/lib/attachments";
import { loadInvoice, type CombinedInvoice, type InvoiceState } from "@/lib/qbo/invoice-input";
import { combinedTaxView } from "@/lib/qbo/invoice-combined";
import { billState, type BillState } from "@/lib/qbo/bill";
import { loadBillInputs } from "@/lib/qbo/bill-input";
import { ShopBillPanel } from "@/components/cds-wo/ShopBillPanel";
import { ShippingCreditForm } from "@/components/cds-wo/ShippingCreditForm";
import { qboStatus, type QboStatus } from "@/lib/qbo/status";
import { createAdminClient } from "@/lib/supabase/admin";
import { deleteConfirmText } from "@/lib/work-order-delete";
import { createClient } from "@/lib/supabase/server";
import { SHOP_DEDUCTION_COLUMNS, deductionLabel, shippingCreditInBillPanel, shippingCreditLock, shopPayable, toShopDeductions } from "@/lib/shop-deductions";
import { automaticShippingText, CUSTOMER_SHIPPING_COLUMNS, toCustomerShipping } from "@/lib/customer-shipping";
import { LabelPanel, type LabelView } from "@/components/shipping/LabelPanel";
import { activeLabels, defaultPackage, shipStationConfigured } from "@/lib/shipstation/views";
import { labelShop, labelShopMismatch, missingLegEnds, shopEnd } from "@/lib/shipstation/ends";
import { packageForShipment } from "@/lib/shipstation/package";
import { LABEL_STATUSES, NEW_SHIPMENT_STATUS } from "@/app/cds/shipping/options";
import { setShipmentLabelStatus, setShipmentStatus } from "@/app/cds/shipping/actions";
import { isCustomerItem, lineItemFor } from "@/lib/customer-items";
import { missingPriceSkus, setPriceMessage } from "@/lib/line-price";
import { ActionForm as ShippingActionForm } from "@/components/cds-admin/ActionForm";
import {
  addLine,
  addPassThroughLine,
  addPricedLine,
  addShipment,
  createQuickBooksInvoice,
  addInternalNote,
  addNote,
  decideAuthorization,
  deleteWorkOrder,
  deleteInternalNote,
  setQuestionPending,
  setLineDescription,
  setLinePrice,
  setLineShopRate,
  deleteNote,
  dispatchWorkOrder,
  prepareCdsUpload,
  registerCdsUpload,
  removeCdsAttachment,
  removeLine,
  removePassThroughLine,
  removeShipment,
  voidLabelAndRemoveShipment,
  setAttachmentShopVisible,
  setStatus,
  linkWorkOrder,
  updateTax,
  updateCustomerShipping,
  updateWorkOrderFields,
  updateWorkOrderFulfillment,
  updateWorkOrderLocation,
  updateWorkOrderManufacturer,
  updateWorkOrderPartNumber,
  updateWorkOrderPo,
  updateWorkOrderUnit,
  updateWorkOrderRequestType,
} from "./actions";

type MaybeOne<T> = T | T[] | null;

type WorkOrder = {
  id: string;
  wo_number: number;
  status: WoStatus;
  customer_id: string;
  location_id: string | null;
  location_label: string;
  site_address: string | null;
  request_type: string;
  fulfillment: string;
  affiliate_id: string | null;
  unit_number: string | null;
  po_number: string | null;
  /** The customer's part number, shown to the shop (Sarah, CDS, 2026-11-20). */
  customer_part_number: string | null;
  /** The manufacturer the customer's request names, shown to the shop (Sarah, CDS, 2026-11-23). */
  customer_manufacturer: string | null;
  requested_work: string;
  vin: string | null;
  mileage: number | null;
  requested_date: string | null;
  return_to_location: boolean;
  pickup_window: string | null;
  /** The pickup day the shop chose (null on orders accepted before 2026-11-19). */
  pickup_date: string | null;
  shop_ship_status: string | null;
  affiliate_invoice_ref: string | null;
  dispatched_at: string | null;
  accepted_at: string | null;
  completed_at: string | null;
  delivered_at: string | null;
  created_at: string;
  updated_at: string;
  customers: MaybeOne<{ name: string; code: string }>;
  affiliates: MaybeOne<{ display_name: string; is_in_house: boolean }>;
  customer_locations: MaybeOne<{ code: string; name: string; default_affiliate_id: string | null; dock_note: string | null }>;
};

type Internal = {
  source: string;
  review_reason: string | null;
  routing_notes: string | null;
  internal_notes: string | null;
  order_type: string | null;
  customer_region: string | null;
  customer_contact_name: string | null;
  customer_contact_email: string | null;
  customer_contact_phone: string | null;
  approved_at: string | null;
  approved_by: string | null;
  approved_by_name: string | null;
  tax_rate: number;
  tax_parts: boolean;
  tax_labor: boolean;
  tax_shipping: boolean;
  tax_jurisdiction: string | null;
  tax_source: string | null;
  ready_to_invoice_at: string | null;
  invoiced_at: string | null;
  qb_invoice_id: string | null;
  qb_invoice_number: string | null;
  qb_tax_total: number | string | null;
  qb_total: number | string | null;
  qb_bill_id: string | null;
  shop_shipping_credit: boolean;
  internal_status: string | null;
  profiles: MaybeOne<{ full_name: string }>;
};

type Financials = {
  customer_subtotal: number;
  shop_subtotal: number;
  shipping_cost: number;
  margin_before_shipping: number;
  margin: number;
  supplier_cost_tbd: boolean;
  /** The automatic customer shipping charge, part of customer_subtotal until the order has its own QuickBooks invoice. */
  customer_shipping: number;
  /** customer_subtotal is the QuickBooks invoice's total - tax (20261119230000_financials_customer_shipping.sql). */
  customer_from_invoice: boolean;
};

type Line = {
  id: string;
  qty: number;
  shop_unit_rate: number | null;
  origin: string;
  description: string | null;
  catalog_items: MaybeOne<{ sku: string; name: string; category: string; price_per_line: boolean; pass_through: boolean }>;
  work_order_line_pricing: MaybeOne<{ customer_unit_price: number; price_source: string; tax_class: string }>;
};

type Component = {
  id: string;
  seq: number;
  component_type: string;
  manufacturer: string | null;
  part_number: string | null;
  serial_number: string | null;
  dp_before: number | null;
  dp_after: number | null;
  weight_before_g: number | null;
  weight_after_g: number | null;
  weight_removed_g: number | null;
  result: string | null;
  result_note: string | null;
};

type AuthRequest = {
  id: string;
  seq: number;
  kind: string;
  qty: number;
  note: string;
  status: string;
  requested_at: string;
  decided_at: string | null;
  customer_approval: string;
  catalog_items: MaybeOne<{ sku: string; name: string }>;
  authorization_decisions: MaybeOne<{ decision_note: string | null; customer_approved_by_name: string | null }>;
};

type Attachment = {
  id: string;
  component_id: string | null;
  category: string;
  storage_path: string;
  file_name: string;
  mime_type: string | null;
  note: string | null;
  shop_visible: boolean;
  uploaded_at: string;
  profiles: MaybeOne<{ full_name: string | null; kind: string | null }>;
  affiliates: MaybeOne<{ display_name: string }>;
};

type Shipment = {
  id: string;
  direction: string;
  carrier: string | null;
  service_level: string | null;
  tracking_number: string | null;
  label_status: string;
  status: string;
  eta_text: string | null;
  delivered_at: string | null;
  created_at: string;
  weight_lb: number | string | null;
  length_in: number | string | null;
  width_in: number | string | null;
  height_in: number | string | null;
  shipment_internal: MaybeOne<{ notes: string | null; quoted_cost: number | null; actual_cost: number | null }>;
};

type ShopRow = {
  id: string;
  display_name: string;
  kind: string;
  city: string | null;
  region: string | null;
  can_egr: boolean | null;
  can_oil_soaked: boolean | null;
  is_in_house: boolean;
};

const DEMO_RE = /\(demo\)/i;

function yesNo(v: boolean | null): string {
  return v === null ? "not set" : v ? "yes" : "no";
}

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** Active customer locations per default shop, in pages (PostgREST returns at most 1000 rows). */
async function loadLocationCounts(supabase: Supabase): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (let from = 0; from < 20000; from += 1000) {
    const { data, error } = await supabase
      .from("customer_locations")
      .select("default_affiliate_id")
      .eq("active", true)
      .not("default_affiliate_id", "is", null)
      .order("id")
      .range(from, from + 999);
    if (error || !data) break;
    for (const r of data as { default_affiliate_id: string }[]) {
      counts.set(r.default_affiliate_id, (counts.get(r.default_affiliate_id) ?? 0) + 1);
    }
    if (data.length < 1000) break;
  }
  return counts;
}

type WoEvent = {
  id: number;
  at: string;
  message: string;
  shop_visible: boolean;
  to_status: WoStatus | null;
  actor: { full_name: string | null } | { full_name: string | null }[] | null;
};

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <div className="small" style={{ fontWeight: 750 }}>
        {label}
      </div>
      <div style={{ marginTop: 3, whiteSpace: "pre-wrap" }}>{children || <span className="small">-</span>}</div>
    </div>
  );
}

/**
 * Who approved the order. The name is stored with the approval, so it stays when that
 * login is deleted later (approved_by then becomes null).
 */
type InboundEmail = {
  id: string;
  from_header: string | null;
  from_address: string | null;
  to_addresses: string[] | null;
  subject: string | null;
  received_at: string;
  body_text: string | null;
  body_html: string | null;
  attachments: unknown;
};

const EMAIL_COLUMNS = "id, from_header, from_address, to_addresses, subject, received_at, body_text, body_html, attachments";

/** File names from the stored attachments list ({ filename } objects). */
function attachmentNames(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((a: { filename?: unknown } | null) => (typeof a?.filename === "string" ? a.filename.trim() : ""))
    .filter(Boolean);
}

/**
 * The email an order was made from, CDS only (inbound_emails has no shop policy). Shown as
 * plain text: the HTML part is converted to text and never rendered.
 */
function OriginalEmail({ email }: { email: InboundEmail }) {
  const body = email.body_text?.trim() ? email.body_text.replace(/\r\n?/g, "\n") : htmlToText(email.body_html ?? "");
  const files = attachmentNames(email.attachments);
  return (
    <details className="summarybox" style={{ gridColumn: "1 / -1" }}>
      <summary className="link">
        Original email: {email.subject || "(no subject)"} <span className="small">{dateTime(email.received_at)}</span>
      </summary>
      <div className="grid2" style={{ marginTop: 10, gap: 12 }}>
        <Fact label="From">{email.from_header || email.from_address}</Fact>
        <Fact label="To">{(email.to_addresses ?? []).join(", ")}</Fact>
        <Fact label="Received">{dateTime(email.received_at)}</Fact>
        <Fact label="Subject">{email.subject}</Fact>
      </div>
      <pre
        className="small"
        style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere", maxHeight: 400, overflowY: "auto", margin: "10px 0 0", fontFamily: "inherit", color: "inherit" }}
      >
        {body || "No text in this email."}
      </pre>
      {files.length > 0 && <div className="small" style={{ marginTop: 8 }}>Attachments: {files.join(", ")}</div>}
    </details>
  );
}

function approvedLabel(internal: Internal | null, currentName: string | null): string {
  if (!internal?.approved_at) return "Not approved yet";
  const when = dateTime(internal.approved_at);
  const name = currentName ?? internal.approved_by_name;
  if (!name) return `Approved ${when}`;
  const removed = internal.approved_by === null ? " (login removed)" : "";
  return `${name}${removed}, ${when}`;
}

/** "WO-104101 and WO-104102" */
function combinedLabels(c: CombinedInvoice): string {
  return c.orders.map((o) => woLabel(o.woNumber)).join(" and ");
}

/** Both WO numbers, the other one as a link. */
function bothLinks(c: CombinedInvoice, woId: string) {
  return c.orders.map((o, i) => (
    <span key={o.id}>
      {i > 0 && " and "}
      {o.id === woId ? (
        <b>{woLabel(o.woNumber)}</b>
      ) : (
        <Link className="link" href={`/cds/work-orders/${o.id}`}>
          {woLabel(o.woNumber)}
        </Link>
      )}
    </span>
  ));
}

/**
 * The two linked work orders on one customer invoice (@/lib/qbo/invoice-combined), with
 * their status and customer lines; the first one gives the invoice header. CDS only.
 */
function CombinedOrders({ combined, woId }: { combined: CombinedInvoice; woId: string }) {
  return (
    <div className="notice" role="note" style={{ marginBottom: 10 }}>
      <b>One invoice for both linked work orders.</b>{" "}
      <span className="small">
        Customer, ship-to, PO and Class come from {woLabel(combined.orders[0].woNumber)}; each shop still gets its own bill.
      </span>
      {combined.orders.map((o) => (
        <div key={o.id} style={{ marginTop: 8 }}>
          {o.id === woId ? (
            <b>{woLabel(o.woNumber)} (this work order)</b>
          ) : (
            <Link className="link" href={`/cds/work-orders/${o.id}`}>
              {woLabel(o.woNumber)}
            </Link>
          )}{" "}
          <StatusBadge status={o.status as WoStatus} />
          {o.lines.length ? (
            <ul className="small" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
              {o.lines.map((l, i) => (
                <li key={i}>
                  {l.qty} x {l.sku} {l.name}
                  {l.description ? ` - ${l.description}` : ""}: {l.amount === null ? "no price yet" : money(l.amount)}
                </li>
              ))}
            </ul>
          ) : (
            <div className="small">No lines yet.</div>
          )}
          {o.shipping > 0 && <div className="small">Shipping: {money(o.shipping)}</div>}
        </div>
      ))}
      {combined.orders.some((o) => o.shipping > 0) && (
        <div className="small" style={{ marginTop: 8 }}>
          The invoice carries the shipping of both (Shipping box, and Shipping & Handling Fee (G) for GESi filters):{" "}
          <b>{money(combined.orders.reduce((sum, o) => sum + o.shipping, 0))}</b>.
        </div>
      )}
    </div>
  );
}

/**
 * Customer invoice in QuickBooks: CDS creates it at any status but cancelled (@/lib/invoice-lock),
 * and it shows once recorded, also while the shop is still working on the order.
 */
function InvoicePanel({
  woId,
  status,
  qbo,
  invoice,
  loadError,
}: {
  woId: string;
  status: WoStatus;
  qbo: QboStatus | null;
  invoice: InvoiceState | null;
  loadError: boolean;
}) {
  const combined = invoice?.combined ?? null;
  if (status === "invoiced" || invoice?.qbInvoiceId) {
    return (
      <section className="section panel-invoice">
        <h3>{status === "invoiced" ? "Invoiced" : "Invoiced in QuickBooks"}</h3>
        {invoice?.qbInvoiceId ? (
          <p>
            QuickBooks invoice <b>{invoice.qbInvoiceNumber ?? `id ${invoice.qbInvoiceId}`}</b>
            {invoice.invoicedAt ? <span className="small"> created {dateTime(invoice.invoicedAt)}</span> : null}
            {combined && combined.orders.every((o) => o.qbInvoiceId === invoice.qbInvoiceId) && (
              <> covers both linked work orders: {bothLinks(combined, woId)}.</>
            )}
          </p>
        ) : (
          <p className="small">No QuickBooks invoice is recorded for this order.</p>
        )}
        {combined && <CombinedOrders combined={combined} woId={woId} />}
        {status !== "invoiced" && (
          <p className="small">
            The shop has not completed the job yet. The order moves to Invoiced when it does. Lines, prices, tax and the
            customer are locked so they match the invoice.
          </p>
        )}
      </section>
    );
  }

  const done = movesToInvoiced(status);
  const heading = status === "ready_to_invoice" ? "Ready to Invoice" : "Customer invoice";
  const pending = invoice?.pendingQb ?? null;
  if (pending) {
    const name = pending.number ?? `id ${pending.id}`;
    return (
      <section className="section panel-invoice">
        <h3>{heading}</h3>
        <div className="notice warning" role="status">
          QuickBooks invoice <b>{name}</b> was created in QuickBooks {dateTime(pending.at)}, but it is not recorded on{" "}
          {combined ? <>{bothLinks(combined, woId)}</> : "the work order"}. Record it below; no second invoice is created.
        </div>
        <ActionForm
          action={createQuickBooksInvoice.bind(null, woId)}
          submitLabel={`Record QuickBooks invoice ${name}`}
          pendingLabel="Recording invoice..."
          buttonClass="btn btn-blue"
          disabled={loadError}
        />
      </section>
    );
  }

  const problems = invoice && !invoice.result.ok ? invoice.result.problems : [];
  const warnings = invoice?.result.warnings ?? [];
  return (
    <section className="section panel-invoice">
      <h3>{heading}</h3>
      {loadError && <div className="notice danger">The invoice details could not be loaded. Reload the page.</div>}
      {qbo && !qbo.connected ? (
        <div className="notice warning">
          QuickBooks is not connected.{" "}
          <Link className="link" href="/cds/admin?tab=settings">
            Connect it in Admin &gt; Settings
          </Link>{" "}
          to create the invoice.
        </div>
      ) : (
        <>
          {combined ? (
            <>
              <p className="small">
                This creates ONE customer invoice in QuickBooks{qbo?.companyName ? ` (${qbo.companyName})` : ""} for{" "}
                {bothLinks(combined, woId)}, with the lines of both; QuickBooks calculates the sales tax from the ship-to address.
                A work order whose shop has not completed the job keeps its status and moves to Invoiced when it does. Lines,
                prices, tax and the customer of both are then locked.
              </p>
              <CombinedOrders combined={combined} woId={woId} />
            </>
          ) : (
            <p className="small">
              {done ? "Work is complete. " : ""}This creates the customer invoice in QuickBooks
              {qbo?.companyName ? ` (${qbo.companyName})` : ""}; QuickBooks calculates the sales tax from the ship-to address.
              {done
                ? ""
                : " The shop has not completed the job yet: the order keeps its status and moves to Invoiced when the shop completes it. Lines, prices, tax and the customer are then locked."}
            </p>
          )}
          {problems.length > 0 && (
            <div className="notice warning" role="status">
              <b>Fix these before invoicing:</b>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
          {warnings.length > 0 && (
            <div className="notice warning" role="status">
              <b>The invoice can be created, but note:</b>
              <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
                {warnings.map((w) => (
                  <li key={w}>{w}</li>
                ))}
              </ul>
            </div>
          )}
          {qbo?.astEnabled === false && (
            <div className="notice warning">Automated Sales Tax is off in QuickBooks: the invoice will have no sales tax.</div>
          )}
          <ActionForm
            action={createQuickBooksInvoice.bind(null, woId)}
            submitLabel={combined ? `Create QuickBooks invoice for ${combinedLabels(combined)}` : "Create QuickBooks invoice"}
            pendingLabel="Creating invoice..."
            buttonClass="btn btn-blue"
            disabled={problems.length > 0 || loadError}
            confirmText={
              combined
                ? `Create one customer invoice in QuickBooks for ${combinedLabels(combined)}? Lines, prices, tax and the customer of both are locked from then on, and the two work orders cannot be unlinked.`
                : done
                  ? "Create the customer invoice in QuickBooks and mark this work order Invoiced?"
                  : "Create the customer invoice in QuickBooks now? Lines, prices, tax and the customer are locked from then on, and the order moves to Invoiced when the shop completes it."
            }
          />
        </>
      )}
    </section>
  );
}

export default async function WorkOrderPage({ params }: PageProps<"/cds/work-orders/[id]">) {
  const profile = await requireCds();
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const supabase = await createClient();

  const { data: woData } = await supabase
    .from("work_orders")
    .select(
      "*, customers(name, code), affiliates(display_name, is_in_house), customer_locations(code, name, default_affiliate_id, dock_note)",
    )
    .eq("id", id)
    .maybeSingle();
  if (!woData) notFound();
  const wo = woData as unknown as WorkOrder;

  const [internalRes, finRes, linesRes, compRes, authRes, attRes, shipRes, eventRes, shopsRes, catalogRes, locationCounts, billingRes, emailsRes, notesRes, internalNotesRes] =
    await Promise.all([
      supabase
        .from("work_order_internal")
        .select(WO_INTERNAL_COLUMNS)
        .eq("work_order_id", id)
        .maybeSingle(),
      supabase
        .from("work_order_financials")
        .select("customer_subtotal, shop_subtotal, shipping_cost, margin_before_shipping, margin, supplier_cost_tbd, customer_shipping, customer_from_invoice")
        .eq("work_order_id", id)
        .maybeSingle(),
      supabase
        .from("work_order_lines")
        .select(
          "id, qty, shop_unit_rate, origin, description, catalog_items(sku, name, category, price_per_line, pass_through), work_order_line_pricing(customer_unit_price, price_source, tax_class)",
        )
        .eq("work_order_id", id)
        .order("created_at"),
      supabase.from("work_order_components").select("*").eq("work_order_id", id).order("seq"),
      supabase
        .from("authorization_requests")
        .select(
          "id, seq, kind, qty, note, status, requested_at, decided_at, customer_approval, catalog_items(sku, name), authorization_decisions(decision_note, customer_approved_by_name)",
        )
        .eq("work_order_id", id)
        .order("seq"),
      supabase
        .from("attachments")
        .select("*, profiles(full_name, kind), affiliates(display_name)")
        .eq("work_order_id", id)
        .order("uploaded_at"),
      supabase
        .from("shipments")
        .select(
          "id, direction, carrier, service_level, tracking_number, label_status, status, eta_text, delivered_at, created_at, weight_lb, length_in, width_in, height_in, shipment_internal(notes, quoted_cost, actual_cost)",
        )
        .eq("work_order_id", id)
        .order("created_at"),
      supabase.from("work_order_events").select(EVENT_SELECT).eq("work_order_id", id).order("at"),
      supabase
        .from("affiliates")
        .select("id, display_name, kind, city, region, can_egr, can_oil_soaked, is_in_house")
        .eq("active", true)
        .order("display_name"),
      supabase
        .from("catalog_items")
        .select("id, sku, name, category, oe_cross, price_per_line, pass_through, variant_of, variant_customer_id")
        .eq("active", true)
        .order("sku"),
      loadLocationCounts(supabase),
      supabase.from("customer_billing").select("tax_exempt").eq("customer_id", wo.customer_id).maybeSingle(),
      supabase.from("inbound_emails").select(EMAIL_COLUMNS).eq("work_order_id", id).order("received_at", { ascending: false }),
      supabase.from("work_order_notes").select("id, author_name, created_at, body").eq("work_order_id", id).order("created_at"),
      supabase
        .from("work_order_internal_notes")
        .select("id, author_name, created_at, body")
        .eq("work_order_id", id)
        .order("created_at"),
    ]);

  // Linked work orders (CDS only, public.work_order_links): the order this one links to and the
  // orders that link to it.
  const [linkOutRes, linkInRes] = await Promise.all([
    supabase.from("work_order_links").select("linked_work_order_id").eq("work_order_id", id).maybeSingle(),
    supabase.from("work_order_links").select("work_order_id").eq("linked_work_order_id", id),
  ]);
  const linksToId = (linkOutRes.data as { linked_work_order_id: string } | null)?.linked_work_order_id ?? null;
  const linkedIds = [
    ...(linksToId ? [linksToId] : []),
    ...((linkInRes.data ?? []) as { work_order_id: string }[]).map((r) => r.work_order_id),
  ];
  const { data: linkedRows } = linkedIds.length
    ? await supabase.from("work_orders").select("id, wo_number").in("id", linkedIds)
    : { data: [] as LinkedOrder[] };
  const linkedById = new Map(((linkedRows ?? []) as LinkedOrder[]).map((o) => [o.id, o]));
  const linksTo = linksToId ? (linkedById.get(linksToId) ?? null) : null;
  const linked = linkedOrders(
    linksTo,
    linkedIds.filter((x) => x !== linksToId).map((x) => linkedById.get(x)).filter((o): o is LinkedOrder => !!o),
  );
  const linkLoadError = Boolean(linkOutRes.error || linkInRes.error);

  // Automatic deductions on the shop's bill (shipped orders: $15 per filter or EGR cooler),
  // computed in the database; already part of work_order_financials.shop_subtotal and margin.
  const { data: deductionRows } = await supabase
    .from("work_order_shop_deductions")
    .select(SHOP_DEDUCTION_COLUMNS)
    .eq("work_order_id", id);
  const deductions = toShopDeductions(deductionRows as Record<string, unknown>[] | null);

  // The shipping charge for the customer invoice's Shipping box (CDS only, computed in the
  // database: 20261119120000_customer_shipping_charge.sql).
  const { data: customerShippingRow } = await supabase
    .from("work_order_customer_shipping")
    .select(CUSTOMER_SHIPPING_COLUMNS)
    .eq("work_order_id", id)
    .maybeSingle();
  const customerShipping = toCustomerShipping(customerShippingRow as Record<string, unknown> | null);

  // "Question Pending" (CDS only): a customer question CDS is following up with the shop.
  const { data: questionData } = await supabase
    .from("work_order_questions")
    .select("question_pending, note, set_at, setter:profiles!work_order_questions_set_by_fkey(full_name)")
    .eq("work_order_id", id)
    .maybeSingle();
  const question = questionData as unknown as {
    question_pending: boolean;
    note: string | null;
    set_at: string | null;
    setter: { full_name: string } | { full_name: string }[] | null;
  } | null;
  const questionOpen = Boolean(question?.question_pending);

  // QuickBooks: the customer invoice can be created at any status but cancelled, and is shown
  // once recorded (@/lib/invoice-lock).
  const qbInvoiceId = (internalRes.data as { qb_invoice_id: string | null } | null)?.qb_invoice_id ?? null;
  const invoiceLockedNow = invoiceLocked(wo.status, qbInvoiceId);
  const showInvoice = wo.status !== "cancelled" || qbInvoiceId !== null;
  let qbo: QboStatus | null = null;
  let invoice: InvoiceState | null = null;
  let invoiceLoadError = false;
  if (showInvoice) {
    try {
      [qbo, invoice] = await Promise.all([qboStatus(supabase), loadInvoice(supabase, id)]);
    } catch {
      invoiceLoadError = true;
    }
  }

  // The shop's bill in QuickBooks (M3): after the shop completes the job it waits for CDS's
  // approval (AFF Bill Pnd Approval), then it is created.
  let shopBill: BillState | null = null;
  let shopBillLoadError = false;
  try {
    const bill = await loadBillInputs(supabase, id);
    shopBill = bill ? billState(bill.inputs, bill.record) : null;
  } catch {
    shopBillLoadError = true;
  }

  // A failed read must not look like an order with no internal row: that hid the shop
  // shipping credit, the QuickBooks invoice, tax and the approver on every order (2026-11-25).
  const internalLoadError = internalRes.error?.message ?? null;
  if (internalLoadError) console.error(`work order ${id}: work_order_internal read failed: ${internalLoadError}`);
  const internal = internalRes.data as unknown as Internal | null;
  const fin = finRes.data as Financials | null;
  const lines = (linesRes.data ?? []) as unknown as Line[];
  const components = (compRes.data ?? []) as Component[];
  const requests = (authRes.data ?? []) as unknown as AuthRequest[];
  const attachments = (attRes.data ?? []) as Attachment[];
  const shipments = (shipRes.data ?? []) as unknown as Shipment[];
  const emails = (emailsRes.data ?? []) as InboundEmail[];
  const notes = (notesRes.data ?? []) as NoteView[];
  const internalNotes = internalNotesHistory(internal?.internal_notes, wo.created_at, (internalNotesRes.data ?? []) as NoteView[]);
  const canShip = shipStationConfigured();
  const [labels, packageDefaults] = shipments.length
    ? await Promise.all([activeLabels(supabase, { workOrderId: id }, true), canShip ? defaultPackage(supabase) : null])
    : [new Map<string, LabelView>(), null];
  const events = (eventRes.data ?? []) as WoEvent[];
  // What this render shows, to warn when someone else saves the order later (@/lib/wo-presence).
  const changeMarker = changeBaseline(wo.updated_at, events);
  const shops = (shopsRes.data ?? []) as ShopRow[];
  const catalog = (catalogRes.data ?? []) as {
    id: string;
    sku: string;
    name: string;
    category: string;
    oe_cross: string | null;
    price_per_line: boolean;
    pass_through: boolean;
    variant_of: string | null;
    variant_customer_id: string | null;
  }[];

  // Signed links for files (bucket is private; checked as CDS above).
  const signed = new Map<string, string>();
  if (attachments.length) {
    try {
      const admin = createAdminClient();
      const { data } = await admin.storage.from("wo-files").createSignedUrls(
        attachments.map((a) => a.storage_path),
        600,
      );
      for (const s of data ?? []) if (s.path && s.signedUrl) signed.set(s.path, s.signedUrl);
    } catch {
      // Links stay hidden if storage is not reachable.
    }
  }

  const customer = one(wo.customers);
  const shop = one(wo.affiliates);
  // CDS's in-house shop: the shop column is what CDS itself paid (CDS cost), not a shop rate.
  const inHouse = Boolean(shop?.is_in_house);
  // "Shipping credit from shop" (CDS only): read-only once the shop's bill is in QuickBooks.
  const creditLock = shippingCreditLock(internal?.qb_bill_id ?? null, shopBill);
  // The same checkbox in the Shop bill box while the bill waits for approval (Sarah, CDS, 2026-11-24).
  const creditInBillPanel = shippingCreditInBillPanel(shopBill, {
    qbBillId: internal?.qb_bill_id ?? null,
    inHouse,
    hasShop: Boolean(shop),
    hasInternal: Boolean(internal),
  });
  const rateLabel = inHouse ? "CDS Cost" : "Shop Rate";
  const location = one(wo.customer_locations);
  const inReview = REVIEW_STATUSES.includes(wo.status);
  const declined = wo.status === "rejected_by_affiliate";

  // Edit order: the customer and Location / Branch picker of Create Work Order, with the
  // locations the email intake matched (when it found more than one) listed first.
  let editCustomers: { id: string; code: string; name: string }[] = [];
  let editLocations: LocationOption[] = [];
  let candidateIds: string[] = [];
  let editLoadError: string | null = null;
  if (inReview) {
    const [custRes, locRes, emailRes] = await Promise.all([
      supabase.from("customers").select("id, code, name").eq("active", true).order("name"),
      loadPickerLocations(supabase),
      supabase.from("inbound_emails").select("parsed->location_candidates").eq("work_order_id", id),
    ]);
    editLoadError = custRes.error?.message ?? locRes.error?.message ?? null;
    editCustomers = (custRes.data ?? []) as { id: string; code: string; name: string }[];
    // The order's own customer stays choosable if it was made inactive.
    if (customer && !editCustomers.some((c) => c.id === wo.customer_id)) {
      editCustomers = [...editCustomers, { id: wo.customer_id, code: customer.code, name: customer.name }];
    }
    editLocations = locRes.data ?? [];
    const rows = (emailRes.data ?? []) as { location_candidates: unknown }[];
    candidateIds = [
      ...new Set(
        rows.flatMap((r) =>
          Array.isArray(r.location_candidates)
            ? r.location_candidates.map((c: { id?: unknown }) => c?.id).filter((v): v is string => isUuid(v))
            : [],
        ),
      ),
    ];
  }
  // Unit # and location after dispatch, until the customer invoice exists (Sarah, CDS,
  // 2026-11-24): the location picker has only the order's customer's locations.
  const unitLocationEditable = canEditUnitOrLocationOnly(wo.status, qbInvoiceId);
  // Fulfillment after dispatch (Sarah, CDS, 2026-11-24): also not once the shop's bill is in
  // QuickBooks or being created (unknown when the bill could not be read: not offered).
  const fulfillmentEditable = canEditFulfillmentOnly(wo.status, qbInvoiceId, creditLock !== null || shopBillLoadError);
  let ownLocations: LocationOption[] = [];
  let ownLocationsError: string | null = null;
  if (unitLocationEditable) {
    const res = await loadPickerLocations(supabase, wo.customer_id);
    ownLocations = res.data ?? [];
    ownLocationsError = res.error?.message ?? null;
  }
  // Lines are locked once the order has a QuickBooks invoice, so they match the invoice. After
  // the shop completed the job CDS still corrects them (kits for loose parts) until the shop's
  // bill is in QuickBooks (unknown when the bill could not be read: locked).
  const linesLocked = linesLockedFor(wo.status, invoiceLockedNow, shopBillLoadError || shopBill?.kind === "created");
  // Items priced per line (Misc. hardware) come from the shop's invoice, so CDS can add and
  // remove them after the work is completed, until the order is invoiced.
  const perLineOpen = !invoiceLockedNow && wo.status !== "cancelled";
  // Shop rates are shop pay, not on the customer invoice: a TBD rate can still be entered
  // after the order is invoiced (it often comes with the shop's invoice), not once cancelled.
  const rateOpen = wo.status !== "cancelled";
  // Misc. hardware: the amount on the shop's invoice. Priced on the order (reconditioned and
  // new filters): CDS enters the customer price, the shop rate is entered on the line.
  const perLineItems = catalog.filter((c) => c.price_per_line && c.pass_through);
  const pricedItems = catalog.filter((c) => c.price_per_line && !c.pass_through);
  const isPerLine = (l: Line) => one(l.catalog_items)?.price_per_line === true;
  const isPassThrough = (l: Line) => isPerLine(l) && one(l.catalog_items)?.pass_through !== false;
  // A line with no shop rate yet (TBD): CDS enters it, also on an invoiced order.
  const canSetRate = (l: Line) => rateOpen && l.shop_unit_rate === null && !isPassThrough(l);
  const removeColumn = !linesLocked || (perLineOpen && lines.some(isPerLine));
  // Lines added before their item had a price (20261117010000_work_order_without_price.sql):
  // "No price" on the line, TBD in the customer totals and margins, and no invoice until set.
  const unpricedSkus = missingPriceSkus(
    lines.map((l) => ({
      sku: one(l.catalog_items)?.sku ?? "item",
      qty: l.qty,
      price: one(l.work_order_line_pricing) ? Number(one(l.work_order_line_pricing)?.customer_unit_price) : null,
    })),
  );
  const priceMissing = unpricedSkus.length > 0;
  // A line priced on the order takes its customer price on the line until the order is
  // invoiced or cancelled (cds_set_line_price), also after the work is completed.
  const canSetPrice = (l: Line) => perLineOpen && isPerLine(l) && !isPassThrough(l) && !one(l.work_order_line_pricing);
  const pricedHere = lines.some(canSetPrice);
  const pricedElsewhere = lines.some((l) => !isPerLine(l) && !one(l.work_order_line_pricing));
  // An order with a QuickBooks invoice keeps its tax like an invoiced one.
  const taxStatus = invoiceLockedNow ? "invoiced" : wo.status;
  const tbd = fin?.supplier_cost_tbd ?? false;
  const approver = one(internal?.profiles ?? null);

  // Tax summary from the line snapshots, the order's tax flags and the customer's tax
  // exemption: the same rule as the QuickBooks invoice (src/lib/tax.ts). Invoiced and
  // cancelled orders show what is stored on them, whatever the customer's exemption is now.
  const customerTaxExempt = orderTaxExempt({
    status: taxStatus,
    customerTaxExempt: (billingRes.data as { tax_exempt: boolean } | null)?.tax_exempt ?? false,
    taxSource: internal?.tax_source ?? null,
  });
  const taxFlags: TaxFlags = {
    taxParts: internal?.tax_parts ?? false,
    taxLabor: internal?.tax_labor ?? false,
    taxShipping: internal?.tax_shipping ?? false,
    customerTaxExempt,
  };
  const rate = customerTaxExempt ? 0 : Number(internal?.tax_rate ?? 0);
  const shopTotal = shopPayable(lines, deductions);
  // Before the QuickBooks invoice exists, the estimate includes the Shipping box. Once it
  // exists, QuickBooks's own tax and total are shown (they include what was sent).
  const shippingInEstimate = !invoiceLockedNow && customerShipping ? customerShipping.amount : 0;
  const estimate = taxSummary(
    [
      ...lines.map((l) => {
        const p = one(l.work_order_line_pricing);
        return { amount: (p?.customer_unit_price ?? 0) * l.qty, taxClass: p?.tax_class ?? null };
      }),
      ...(shippingInEstimate > 0 ? [{ amount: shippingInEstimate, taxClass: "shipping" }] : []),
    ],
    taxFlags,
    rate,
  );
  const { subtotal, taxable } = estimate;
  // QuickBooks calculates the sales tax (Automated Sales Tax, from the ship-to address): once
  // the order has a QuickBooks invoice the box shows its tax and total, before that the
  // portal's figure as an estimate (@/lib/tax invoiceTaxView).
  const amount = (v: number | string | null | undefined) => (v === null || v === undefined ? null : Number(v));
  // A QuickBooks invoice that covers both linked work orders: its tax and total are for both.
  const taxView = combinedTaxView(invoiceTaxView({
    qbInvoiceId: internal?.qb_invoice_id ?? null,
    qbInvoiceNumber: internal?.qb_invoice_number ?? null,
    qbTaxTotal: amount(internal?.qb_tax_total),
    qbTotal: amount(internal?.qb_total),
    customerTaxExempt,
    rate,
    jurisdiction: internal?.tax_jurisdiction ?? null,
    estimate,
  }), Boolean(internal?.qb_invoice_id), invoice?.combined?.orders.every((o) => o.qbInvoiceId === internal?.qb_invoice_id) ? invoice.combined.orders.map((o) => o.woNumber) : null);
  const compName = new Map(components.map((c) => [c.id, `${c.component_type} #${c.seq}`]));
  const locationDefault = location?.default_affiliate_id ?? null;
  const defaultShop = dispatchShopDefault({ status: wo.status, affiliateId: wo.affiliate_id, locationDefault });
  // Rates and labels for legs to or from the shop: the order's shop, or while it is in review
  // the planned shop (the Review & Dispatch default, if that shop is still active).
  const labelShopNow = (() => {
    const s = labelShop({ status: wo.status, affiliateId: wo.affiliate_id, locationDefault });
    if (!s) return null;
    if (!s.planned) return { ...s, name: shop?.display_name ?? null };
    const active = shops.find((x) => x.id === s.affiliateId);
    return active ? { ...s, name: active.display_name } : null;
  })();

  // Dispatch picker: the shop the order is with first (unless it declined), then the
  // location's default shop, then the rest by name.
  const currentShop = !declined ? wo.affiliate_id : null;
  const shopRank = (id: string) => (currentShop && id === currentShop ? 0 : id === locationDefault ? 1 : 2);
  const shopOptions: SearchOption[] = [...shops]
    .sort((a, b) => shopRank(a.id) - shopRank(b.id))
    .map((s) => {
      const marks = [
        currentShop && s.id === currentShop ? "(current shop)" : "",
        s.id === locationDefault ? "(location default)" : "",
        declined && s.id === wo.affiliate_id ? "(declined)" : "",
        // Demo shops carry "(demo)" in their name on staging; mark any other "demo" shop too.
        /\bdemo\b/i.test(s.display_name) && !DEMO_RE.test(s.display_name) ? "(demo)" : "",
        s.kind === "parts_supplier" ? "(parts supplier)" : "",
        s.is_in_house ? "(CDS in-house sale)" : "",
      ].filter(Boolean);
      const place = [s.city, s.region].filter(Boolean).join(", ") || "No city";
      const n = locationCounts.get(s.id) ?? 0;
      return {
        value: s.id,
        label: [s.display_name, ...marks].join(" "),
        hint: `${place} - EGR ${yesNo(s.can_egr)} - oil soaked ${yesNo(s.can_oil_soaked)} - ${n} ${n === 1 ? "location" : "locations"}`,
        keywords: s.kind === "parts_supplier" ? "supplier parts" : undefined,
      };
    });
  // Customer items (First Student's AM gaskets and clamps) are never picked by hand: the
  // regular item becomes the customer item on that customer's orders (database trigger).
  const skuById = new Map(catalog.map((c) => [c.id, c.sku]));
  const catalogOptions: SearchOption[] = catalog
    .filter((c) => !c.price_per_line && !isCustomerItem(c))
    .map((c) => {
      const used = lineItemFor(c.id, wo.customer_id, catalog);
      const category = CATEGORY_LABEL[c.category] ?? c.category;
      return {
        value: c.id,
        label: `${c.sku} - ${c.name}`,
        hint: used === c.id ? category : `${category} - added as ${skuById.get(used)} for this customer`,
        keywords: c.oe_cross ?? undefined,
      };
    });

  // Lines priced below what the shop is paid lose money on every unit.
  const isNegative = (l: Line) => {
    const p = one(l.work_order_line_pricing);
    return l.shop_unit_rate !== null && p !== null && Number(p.customer_unit_price) < Number(l.shop_unit_rate);
  };
  const negativeLines = lines.filter(isNegative);

  // A QuickBooks invoice stays in QuickBooks when the order is deleted: say so before deleting.
  const pendingQb = invoice?.pendingQb ?? null;
  const qbInvoice = internal?.qb_invoice_id
    ? { id: internal.qb_invoice_id, number: internal.qb_invoice_number }
    : pendingQb
      ? { id: pendingQb.id, number: pendingQb.number }
      : null;

  return (
    <>
      <MarkSeen workOrderId={id} />
      <div className="row between">
        <div className="title">
          <h1>{woLabel(wo.wo_number)}</h1>
          <p>
            {customer?.name ?? "Unknown customer"} • {wo.location_label} • Unit {wo.unit_number ?? "-"}
          </p>
        </div>
        <div className="row">
          <Link className="btn btn-secondary" href="/cds">
            Back
          </Link>
          {inReview && <span className="status pending_review">NOT SENT TO AFFILIATE</span>}
        </div>
      </div>

      <WorkOrderPresence
        workOrderId={id}
        selfId={profile.id}
        selfName={profile.full_name}
        baselineUpdatedAt={changeMarker.updatedAt}
        baselineEventAt={changeMarker.eventAt}
      />

      {internalLoadError && (
        <div className="notice danger" role="alert" style={{ marginTop: 12 }}>
          This order&apos;s internal details (shipping credit, QuickBooks invoice, tax, approval, routing notes) could not be
          loaded, so they are missing below. Reload the page; if this stays, report it: {internalLoadError}
        </div>
      )}

      <ActionMessageGroup>
        <div className={questionOpen ? styles.questionPanel : undefined} id="question-pending" style={questionOpen ? undefined : { marginTop: 18 }}>
          {questionOpen ? (
            <>
              <div className="row between" style={{ alignItems: "flex-start", gap: 12 }}>
                <div>
                  <span className={styles.questionBadge}>Question Pending</span>
                  {question?.note && <p style={{ margin: "8px 0 0" }}>{question.note}</p>}
                  <p className="small" style={{ margin: "6px 0 0" }}>
                    Set by {one(question?.setter ?? null)?.full_name ?? "CDS"}
                    {question?.set_at ? ` on ${dateTime(question.set_at)}` : ""}. The shop does not see this.
                  </p>
                </div>
                <ActionForm
                  action={setQuestionPending.bind(null, wo.id, false)}
                  submitLabel="Clear Question Pending"
                  pendingLabel="Clearing..."
                  buttonClass="btn btn-secondary"
                />
              </div>
            </>
          ) : (
            <ActionForm
              action={setQuestionPending.bind(null, wo.id, true)}
              submitLabel="Mark Question Pending"
              buttonClass="btn btn-secondary"
              inline
            >
              <div className="field" style={{ flex: 1, minWidth: 240 }}>
                <label htmlFor="question-note">Customer question for the shop (optional, CDS only)</label>
                <input id="question-note" name="question_note" maxLength={QUESTION_NOTE_MAX} placeholder="What does Ryder want to know?" />
              </div>
            </ActionForm>
          )}
        </div>
      </ActionMessageGroup>

      <div className="grid4" style={{ margin: "22px 0" }}>
        <div className="card">
          <div className="small">STATUS</div>
          <div style={{ marginTop: 10 }}>
            <StatusBadge status={wo.status} />
          </div>
        </div>
        <div className="card">
          <div className="small">{shopPayableLabel(inHouse).toUpperCase()}</div>
          <div className="bigAmount">{tbd ? "TBD" : money(fin?.shop_subtotal ?? shopTotal)}</div>
        </div>
        <div className="card">
          <div className="small">CUSTOMER SUBTOTAL (BEFORE TAX)</div>
          <div className="bigAmount">{priceMissing ? "TBD" : money(fin?.customer_subtotal ?? subtotal)}</div>
          {!priceMissing && fin?.customer_from_invoice ? (
            <div className="small">QuickBooks invoice{internal?.qb_invoice_number ? ` ${internal.qb_invoice_number}` : ""} total less tax</div>
          ) : (
            !priceMissing &&
            fin &&
            Number(fin.customer_shipping) > 0 && <div className="small">Incl. {money(fin.customer_shipping)} shipping charge</div>
          )}
        </div>
        <div className="card">
          <div className="small">GROSS MARGIN</div>
          <div className="bigAmount">{tbd || priceMissing ? "TBD" : money(fin?.margin)}</div>
          {fin && Number(fin.shipping_cost) > 0 && (
            <div className="small">After {money(fin.shipping_cost)} shipping cost</div>
          )}
        </div>
      </div>

      <div className="split">
        {/* ---------------------------------------------------------- left column */}
        <div>
          <section className="section" style={{ marginTop: 0 }}>
            <h3>Work order</h3>
            <div className="grid2">
              {unitLocationEditable && (
                <Fact label="Unit #">
                  {wo.unit_number ?? <span className="small">Missing</span>}
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Edit unit</summary>
                    <ActionForm action={updateWorkOrderUnit.bind(null, wo.id)} submitLabel="Save unit" buttonClass="btn btn-secondary" inline>
                      <div className="field" style={{ flex: 1, minWidth: 160 }}>
                        <label htmlFor="edit-unit-only">Unit #</label>
                        <input id="edit-unit-only" name="unit_number" className="input" defaultValue={wo.unit_number ?? ""} required maxLength={100} />
                      </div>
                    </ActionForm>
                  </details>
                </Fact>
              )}
              <Fact label="PO">
                {wo.po_number ?? <span className="small">Missing</span>}
                {canEditPoOnly(wo.status) && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Edit PO</summary>
                    {qbInvoiceId && (
                      <div className="notice warning" style={{ margin: "6px 0" }}>
                        {PO_IN_QUICKBOOKS_NOTE}
                      </div>
                    )}
                    <ActionForm action={updateWorkOrderPo.bind(null, wo.id)} submitLabel="Save PO" buttonClass="btn btn-secondary" inline>
                      <div className="field" style={{ flex: 1, minWidth: 160 }}>
                        <label htmlFor="edit-po-only">PO #</label>
                        <input id="edit-po-only" name="po_number" className="input" defaultValue={wo.po_number ?? ""} maxLength={100} />
                      </div>
                    </ActionForm>
                  </details>
                )}
              </Fact>
              <Fact label="Part #">
                {wo.customer_part_number ?? <span className="small">None</span>}
                {canEditPoOnly(wo.status) && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Edit Part #</summary>
                    <ActionForm action={updateWorkOrderPartNumber.bind(null, wo.id)} submitLabel="Save Part #" buttonClass="btn btn-secondary" inline>
                      <div className="field" style={{ flex: 1, minWidth: 160 }}>
                        <label htmlFor="edit-part-number-only">Part #</label>
                        <input
                          id="edit-part-number-only"
                          name="customer_part_number"
                          className="input"
                          defaultValue={wo.customer_part_number ?? ""}
                          maxLength={200}
                        />
                      </div>
                    </ActionForm>
                  </details>
                )}
              </Fact>
              <Fact label="Manufacturer (customer)">
                {wo.customer_manufacturer ?? <span className="small">None</span>}
                {canEditPoOnly(wo.status) && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Edit manufacturer</summary>
                    <ActionForm action={updateWorkOrderManufacturer.bind(null, wo.id)} submitLabel="Save manufacturer" buttonClass="btn btn-secondary" inline>
                      <div className="field" style={{ flex: 1, minWidth: 160 }}>
                        <label htmlFor="edit-customer-manufacturer-only">Manufacturer (customer)</label>
                        <input
                          id="edit-customer-manufacturer-only"
                          name="customer_manufacturer"
                          className="input"
                          defaultValue={wo.customer_manufacturer ?? ""}
                          maxLength={100}
                        />
                      </div>
                    </ActionForm>
                  </details>
                )}
              </Fact>
              <Fact label="Affiliate">{shop?.display_name ?? "Not assigned"}</Fact>
              <Fact label="Linked work orders">
                {linkLoadError ? (
                  <span className="small">The linked work orders could not be loaded. Reload the page.</span>
                ) : linked.length ? (
                  linked.map((o, i) => (
                    <span key={o.id}>
                      {i > 0 && ", "}
                      Linked to{" "}
                      <Link className="link" href={`/cds/work-orders/${o.id}`}>
                        {woLabel(o.wo_number)}
                      </Link>
                    </span>
                  ))
                ) : (
                  <span className="small">None</span>
                )}
                <details style={{ marginTop: 6 }}>
                  <summary className="small link">{linksTo ? "Change link" : "Link to another work order"}</summary>
                  <p className="small" style={{ margin: "6px 0" }}>
                    For one customer order split across shops: create the second work order as usual, then link it here. Both
                    pages show the link (CDS only; shops never see it). The two get ONE customer invoice in QuickBooks with the
                    lines of both; each shop still gets its own bill. A work order that already has its invoice cannot be linked,
                    and the link cannot be removed once the invoice is created. Leave the box empty to remove this order&apos;s
                    link.
                  </p>
                  <ActionForm action={linkWorkOrder.bind(null, wo.id)} submitLabel="Save link" buttonClass="btn btn-secondary" inline>
                    <div className="field" style={{ flex: 1, minWidth: 160 }}>
                      <label htmlFor="link-wo">WO number</label>
                      <input
                        id="link-wo"
                        name="linked_wo_number"
                        className="input"
                        defaultValue={linksTo ? String(linksTo.wo_number) : ""}
                        placeholder="e.g. 104101"
                        maxLength={20}
                        autoComplete="off"
                      />
                    </div>
                  </ActionForm>
                </details>
              </Fact>
              <Fact label="Approved By">
                {approvedLabel(internal, approver?.full_name ?? null)}
              </Fact>
              <Fact label="Affiliate Invoice / Reference #">{wo.affiliate_invoice_ref}</Fact>
              <Fact label="Pickup / ship-to address">{wo.site_address}</Fact>
              <Fact label="Request Type">
                {REQUEST_TYPE_LABEL[wo.request_type] ?? wo.request_type}
                {canEditRequestTypeOnly(wo.status) && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Change request type</summary>
                    <ActionForm
                      action={updateWorkOrderRequestType.bind(null, wo.id)}
                      submitLabel="Save type"
                      buttonClass="btn btn-secondary"
                      inline
                    >
                      <div className="field" style={{ flex: 1, minWidth: 160 }}>
                        <label htmlFor="edit-type-only">Request Type</label>
                        <select id="edit-type-only" name="request_type" defaultValue={wo.request_type}>
                          {Object.entries(REQUEST_TYPE_LABEL).map(([v, l]) => (
                            <option key={v} value={v}>
                              {l}
                            </option>
                          ))}
                        </select>
                      </div>
                    </ActionForm>
                    <p className="small" style={{ margin: "4px 0 0" }}>
                      Parts Only: the shop is not asked for components or measurements.
                    </p>
                  </details>
                )}
              </Fact>
              <Fact label="Fulfillment">
                {FULFILLMENT_LABEL[wo.fulfillment] ?? wo.fulfillment}
                {fulfillmentEditable && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">Edit fulfillment</summary>
                    <p className="small" style={{ margin: "6px 0" }}>
                      The shop sees the new method on its job right away; no email is sent. Shipping clears the pickup day and
                      window.
                    </p>
                    {wo.fulfillment !== "pickup" && labels.size > 0 && (
                      <div className="notice warning" style={{ margin: "6px 0" }}>
                        This order has a shipping label. Void it in Logistics before switching to shop pickup.
                      </div>
                    )}
                    <ActionForm
                      action={updateWorkOrderFulfillment.bind(null, wo.id)}
                      submitLabel="Save fulfillment"
                      buttonClass="btn btn-secondary"
                      confirmText="Change the fulfillment method of this order? The shop sees the change on its job."
                      inline
                    >
                      <div className="field" style={{ flex: 1, minWidth: 200 }}>
                        <label htmlFor="edit-fulfillment-only">Fulfillment</label>
                        <select
                          id="edit-fulfillment-only"
                          name="fulfillment"
                          defaultValue={wo.fulfillment === "pickup" ? "pickup" : wo.fulfillment === "shipping" ? "shipping" : ""}
                          required
                        >
                          {wo.fulfillment !== "pickup" && wo.fulfillment !== "shipping" && (
                            <option value="" disabled>
                              Choose
                            </option>
                          )}
                          {FULFILLMENT_AFTER_DISPATCH.map((v) => (
                            <option key={v} value={v}>
                              {FULFILLMENT_LABEL[v]}
                            </option>
                          ))}
                        </select>
                      </div>
                    </ActionForm>
                  </details>
                )}
              </Fact>
              {wo.fulfillment === "pickup" ? (
                <Fact label="Pickup day / window">{pickupEtaLabel(wo.pickup_window, wo.pickup_date)}</Fact>
              ) : (
                <Fact label="Shop shipping status">{wo.shop_ship_status ? SHIP_STATUS_LABEL[wo.shop_ship_status] : null}</Fact>
              )}
              <Fact label="Requested work">
                {wo.requested_work}
                {wo.return_to_location ? "\nReturn to the customer's location" : ""}
              </Fact>
              {(wo.vin || wo.mileage !== null) && (
                <Fact label="VIN / mileage">
                  {[wo.vin, wo.mileage !== null ? `${wo.mileage.toLocaleString("en-US")} mi` : null].filter(Boolean).join(" · ")}
                </Fact>
              )}
              {wo.requested_date && <Fact label="Requested date">{wo.requested_date}</Fact>}
              {(internal?.customer_contact_name || internal?.customer_contact_email || internal?.customer_contact_phone) && (
                <Fact label="Customer contact">
                  {[internal.customer_contact_name, internal.customer_contact_email, internal.customer_contact_phone].filter(Boolean).join("\n")}
                </Fact>
              )}
              {(internal?.order_type || internal?.customer_region) && (
                <Fact label="Customer order type / region">{[internal.order_type, internal.customer_region].filter(Boolean).join(" · ")}</Fact>
              )}
              <Fact label="Location">
                {wo.location_label}
                {location?.dock_note ? `\nDock: ${location.dock_note}` : ""}
                {unitLocationEditable && (
                  <details style={{ marginTop: 6 }}>
                    <summary className="small link">{wo.location_id ? "Edit location" : "Set location"}</summary>
                    <p className="small" style={{ margin: "6px 0" }}>
                      One of {customer?.name ?? "the customer"}&apos;s locations. The label, ship-to address, routing notes and
                      starting tax follow it; the shop, fulfillment, shipments and lines stay as they are.
                    </p>
                    {labels.size > 0 && (
                      <div className="notice warning" style={{ margin: "6px 0" }}>
                        {LABELS_KEEP_OLD_ADDRESS_NOTE}
                      </div>
                    )}
                    {ownLocationsError ? (
                      <div className="notice danger">Could not load the customer&apos;s locations: {ownLocationsError}</div>
                    ) : (
                      <ActionForm action={updateWorkOrderLocation.bind(null, wo.id)} submitLabel="Save location" buttonClass="btn btn-secondary">
                        <OrderLocationOnlyField customerId={wo.customer_id} locations={ownLocations} locationId={wo.location_id} />
                      </ActionForm>
                    )}
                  </details>
                )}
              </Fact>
              <Fact label="Routing notes">{internal?.routing_notes}</Fact>
              {emails.map((e) => (
                <OriginalEmail key={e.id} email={e} />
              ))}
              {emailsRes.error && (
                <div className="small" style={{ gridColumn: "1 / -1" }}>
                  The original email could not be loaded. Reload the page.
                </div>
              )}
              <Fact label="Created">
                {dateTime(wo.created_at)} ({internal?.source === "manual" ? "manual" : internal?.source})
              </Fact>
              <Fact label="Dispatched / completed / delivered">
                {[
                  wo.dispatched_at && `Dispatched ${dateTime(wo.dispatched_at)}`,
                  wo.completed_at && `Completed ${dateTime(wo.completed_at)}`,
                  wo.delivered_at && `Delivered ${dateTime(wo.delivered_at)}`,
                ]
                  .filter(Boolean)
                  .join("\n")}
              </Fact>
            </div>
          </section>

          <section className="section">
            <h3>Logistics</h3>
            {shipments.length === 0 &&
              (wo.fulfillment === "pickup" ? (
                <div className="notice">{noShipmentsNotice(wo.fulfillment)}</div>
              ) : (
                <p className="small">{noShipmentsNotice(wo.fulfillment)}</p>
              ))}
            <div style={{ display: "grid", gap: 10 }}>
              {shipments.map((s) => {
                const si = one(s.shipment_internal);
                const activeLabel = labels.get(s.id) ?? null;
                const removal = shipmentRemoval({ activeLabel: labels.has(s.id), invoiced: invoiceLockedNow });
                return (
                  <div key={s.id} className="summarybox">
                    <div className="row between">
                      <b>{DIRECTION_LABEL[s.direction] ?? s.direction}</b>
                      {/* The Shipping page's status action and options. */}
                      <ShippingActionForm
                        key={`${s.id}-${s.status}`}
                        action={setShipmentStatus.bind(null, s.id)}
                        submitLabel="Set"
                        submitClassName="btn btn-secondary btn-small"
                        inline
                      >
                        <select
                          name="status"
                          defaultValue={s.status}
                          aria-label="Shipment status"
                          style={{ padding: "5px 6px", fontSize: 12, width: "auto" }}
                        >
                          {Object.entries(SHIPMENT_STATUS_LABEL).map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </ShippingActionForm>
                    </div>
                    <div className="small">
                      {s.carrier ?? "Carrier not set"}
                      {s.service_level ? ` • ${s.service_level}` : ""} • Label: {LABEL_STATUS_LABEL[s.label_status] ?? s.label_status}
                      {shipmentEta(s) ? ` • ETA ${shipmentEta(s)}` : ""}
                      {s.delivered_at ? ` • Delivered ${dateTime(s.delivered_at)}` : ""}
                    </div>
                    <div style={{ marginTop: 6 }}>
                      {/* The Shipping page's label status action and rule. */}
                      <ShippingActionForm
                        key={`${s.id}-${s.label_status}`}
                        action={setShipmentLabelStatus.bind(null, s.id)}
                        submitLabel="Set"
                        submitClassName="btn btn-secondary btn-small"
                        inline
                      >
                        <label className="small" htmlFor={`label-status-${s.id}`} style={{ fontWeight: 750 }}>
                          Label status
                        </label>
                        <select
                          id={`label-status-${s.id}`}
                          name="label_status"
                          defaultValue={s.label_status}
                          style={{ padding: "5px 6px", fontSize: 12, width: "auto" }}
                        >
                          {LABEL_STATUSES.map((l) => (
                            <option key={l.value} value={l.value}>
                              {l.label}
                            </option>
                          ))}
                        </select>
                      </ShippingActionForm>
                    </div>
                    <div style={{ fontSize: 18, fontWeight: 850, color: "var(--blue)", margin: "6px 0" }}>
                      Tracking # {s.tracking_number ?? "Pending"}
                    </div>
                    <div className="small">
                      Quoted {money(si?.quoted_cost)} • Actual {money(si?.actual_cost)}
                      {si?.notes ? ` • ${si.notes}` : ""}
                    </div>
                    {canShip && !labels.has(s.id) && missingLegEnds(s.direction, { affiliateId: labelShopNow?.affiliateId ?? null, locationId: wo.location_id }).map((p) => (
                      <div key={p} className="notice warning">
                        {p}. Rates and labels need its address.
                      </div>
                    ))}
                    {(() => {
                      const end = shopEnd(s.direction);
                      const label = labels.get(s.id) ?? null;
                      if (!end) return null;
                      const mismatch = label?.shop ? labelShopMismatch({ shopId: label.shop.id, shopName: label.shop.name }, { shop: labelShopNow, shopName: labelShopNow?.name ?? null }) : null;
                      if (mismatch) return <div className="notice danger">{mismatch}</div>;
                      // Before dispatch: say which shop the label is (or will be) addressed to.
                      if (!labelShopNow?.planned || (!label && !canShip)) return null;
                      return (
                        <div className="small" style={{ marginTop: 4 }}>
                          <b>Label {end === "to" ? "to" : "from"}:</b> {(label?.shop?.name ?? labelShopNow.name) || "the planned shop"} (planned, not yet dispatched)
                        </div>
                      );
                    })()}
                    <div style={{ marginTop: 8 }}>
                      <LabelPanel
                        shipmentId={s.id}
                        woId={wo.id}
                        label={labels.get(s.id) ?? null}
                        configured={canShip}
                        pkg={packageForShipment(s, packageDefaults)}
                      />
                    </div>
                    {removal === "remove" && (
                      <div style={{ marginTop: 8 }}>
                        <ActionForm
                          action={removeShipment.bind(null, wo.id, s.id)}
                          submitLabel="Remove"
                          pendingLabel="..."
                          buttonClass="remove"
                          confirmText="Remove this shipment from the work order? Its notes and costs are removed too."
                        />
                      </div>
                    )}
                    {removal === "void_and_remove" && activeLabel && (
                      <div style={{ marginTop: 8 }}>
                        <ActionForm
                          action={voidLabelAndRemoveShipment.bind(null, wo.id, s.id)}
                          submitLabel="Void label and remove"
                          pendingLabel="Voiding..."
                          buttonClass="remove"
                          confirmText={voidAndRemoveConfirm(activeLabel)}
                        />
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
            <details style={{ marginTop: 14 }}>
              <summary className="link">Add shipment</summary>
              <ActionForm action={addShipment.bind(null, wo.id)} submitLabel="Save Shipment" resetOnSuccess className="summarybox">
                <div className="grid3">
                  <div className="field">
                    <label htmlFor="ship-direction">Direction</label>
                    <select id="ship-direction" name="direction" defaultValue={defaultShipmentDirection(wo.fulfillment)}>
                      {Object.entries(DIRECTION_LABEL).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ship-carrier">Carrier</label>
                    <select id="ship-carrier" name="carrier" defaultValue="UPS">
                      <option value="UPS">UPS</option>
                      <option value="FedEx">FedEx</option>
                      <option value="USPS">USPS</option>
                      <option value="Other">Other</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ship-service">Service level</label>
                    <input id="ship-service" name="service_level" className="input" placeholder="Ground" maxLength={100} />
                  </div>
                  <div className="field">
                    <label htmlFor="ship-tracking">Tracking #</label>
                    <input id="ship-tracking" name="tracking_number" className="input" maxLength={100} />
                  </div>
                  <div className="field">
                    <label htmlFor="ship-status">Status</label>
                    <select id="ship-status" name="status" defaultValue={NEW_SHIPMENT_STATUS}>
                      {Object.entries(SHIPMENT_STATUS_LABEL).map(([v, l]) => (
                        <option key={v} value={v}>
                          {l}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="ship-quoted">Quoted cost</label>
                    <input id="ship-quoted" name="quoted_cost" className="input" type="number" min="0" step="0.01" />
                  </div>
                  <div className="field">
                    <label htmlFor="ship-actual">Actual cost</label>
                    <input id="ship-actual" name="actual_cost" className="input" type="number" min="0" step="0.01" />
                  </div>
                </div>
                <div className="field">
                  <label htmlFor="ship-notes">Notes (CDS only)</label>
                  <input id="ship-notes" name="notes" className="input" maxLength={2000} />
                </div>
              </ActionForm>
            </details>
            <p className="small" style={{ marginTop: 12 }}>
              {addShipmentHelp(shipments.length)} Addresses come from the customer location and the shop (Shipping settings
              hold CDS&apos;s phone and address).
            </p>
          </section>

          {wo.request_type !== "parts_only" && (
            <section className="section">
              <h3>Components received</h3>
              {components.length === 0 ? (
                <p className="small">The shop has not entered any components yet.</p>
              ) : (
                components.map((c) => (
                  <div key={c.id} className="component">
                    <div className="row between">
                      <b>
                        {c.component_type} #{c.seq}
                      </b>
                      {c.result ? (
                        <span className={`tag${c.result === "condemned" ? "" : " green"}`}>
                          {COMPONENT_RESULT_LABEL[c.result] ?? c.result}
                        </span>
                      ) : (
                        <span className="tag">No result yet</span>
                      )}
                    </div>
                    <div className="grid3" style={{ marginTop: 10 }}>
                      <Fact label="Manufacturer">{c.manufacturer}</Fact>
                      <Fact label="Part #">{c.part_number}</Fact>
                      <Fact label="Serial #">{c.serial_number}</Fact>
                      {c.component_type !== "EGR" && (
                        <>
                          {/* Blank DOC and SCR readings show N/A (optional for them, Sarah, CDS, 2026-11-17). */}
                          <Fact label="DP Before">{measurementText(c.component_type, c.dp_before)}</Fact>
                          <Fact label="DP After">{measurementText(c.component_type, c.dp_after)}</Fact>
                          <Fact label="Weight Before">{measurementText(c.component_type, c.weight_before_g, " g")}</Fact>
                          <Fact label="Weight After">{measurementText(c.component_type, c.weight_after_g, " g")}</Fact>
                          <Fact label="Weight Removed">{measurementText(c.component_type, c.weight_removed_g, " g")}</Fact>
                        </>
                      )}
                      <Fact label="Result note">{c.result_note}</Fact>
                    </div>
                  </div>
                ))
              )}
            </section>
          )}

          <section className="section">
            <h3>Services &amp; parts</h3>
            {priceMissing && (
              <div className="notice" role="status">
                {setPriceMessage(unpricedSkus)}
                {pricedHere && " Enter the customer price on the line."}
                {pricedElsewhere && (
                  <>
                    {" "}
                    Set the customer&apos;s price on <Link href="/cds/pricing">Pricing</Link> or the fleet price on{" "}
                    <Link href="/cds/catalog">Catalog</Link>; this order picks it up.
                  </>
                )}
              </div>
            )}
            {negativeLines.length > 0 && (
              <div className="notice danger" role="status">
                <b>Negative margin:</b> {negativeLines.length === 1 ? "1 line is" : `${negativeLines.length} lines are`} priced
                below the {inHouse ? "CDS cost" : "shop rate"} ({negativeLines.map((l) => one(l.catalog_items)?.sku ?? "item").join(", ")}). Check the
                customer price before dispatch and invoicing.
              </div>
            )}
            <div className="tablewrap">
              <table style={{ minWidth: 820 }}>
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Qty</th>
                    <th className="num">{rateLabel}</th>
                    <th className="num">Customer Price</th>
                    <th>Price Source</th>
                    <th>Tax Class</th>
                    <th className="num">Line Margin</th>
                    {removeColumn && <th />}
                  </tr>
                </thead>
                <tbody>
                  {lines.length === 0 && (
                    <tr>
                      <td colSpan={removeColumn ? 8 : 7} className="small" style={{ textAlign: "center" }}>
                        No services or parts yet. Add at least one before dispatch.
                      </td>
                    </tr>
                  )}
                  {lines.map((l) => {
                    const item = one(l.catalog_items);
                    const p = one(l.work_order_line_pricing);
                    const shopAmt = (l.shop_unit_rate ?? 0) * l.qty;
                    const custAmt = (p?.customer_unit_price ?? 0) * l.qty;
                    const negative = isNegative(l);
                    return (
                      <tr key={l.id} className={negative ? styles.negRow : undefined}>
                        <td>
                          <b>{item?.sku}</b>
                          <div className="small">{item?.name}</div>
                          {canEditLineDescription(item?.category, wo.status, invoiceLockedNow) ? (
                            <ActionForm
                              action={setLineDescription.bind(null, wo.id, l.id)}
                              submitLabel="Save"
                              pendingLabel="..."
                              inline
                              buttonClass="btn btn-secondary btn-small"
                            >
                              <input
                                key={l.description ?? ""}
                                name="description"
                                className="input"
                                maxLength={500}
                                defaultValue={l.description ?? ""}
                                placeholder="Description (prints on the invoice)"
                                aria-label={`Description for ${item?.sku ?? "this line"} (prints on the invoice)`}
                              />
                            </ActionForm>
                          ) : (
                            l.description && <div className="small">{l.description}</div>
                          )}
                          {isPassThrough(l) && <span className="tag">Shop invoice amount, no upcharge</span>}
                          {isPerLine(l) && !isPassThrough(l) && <span className="tag">Price set on this order</span>}
                          {negative && (
                            <div>
                              <span className={styles.negTag} title={`The customer price is lower than the ${rateLabel.toLowerCase()}`}>
                                Below {rateLabel.toLowerCase()}
                              </span>
                            </div>
                          )}
                          {l.origin !== "cds_order" && (
                            <span className="tag blue">{l.origin === "shop_added" ? "Added by shop" : "Extra work request"}</span>
                          )}
                        </td>
                        <td className="num">{l.qty}</td>
                        <td className="num">
                          <span className="money">{l.shop_unit_rate === null ? "TBD" : money(shopAmt)}</span>
                          <div className="small">{l.shop_unit_rate === null ? "" : `${money(l.shop_unit_rate)} each`}</div>
                          {canSetRate(l) && (
                            <ActionForm
                              action={setLineShopRate.bind(null, wo.id, l.id)}
                              submitLabel="Set"
                              pendingLabel="..."
                              inline
                              buttonClass="btn btn-secondary btn-small"
                            >
                              <input
                                name="amount"
                                className="input"
                                inputMode="decimal"
                                required
                                placeholder={`${rateLabel} each`}
                                aria-label={`${rateLabel} each for ${item?.sku ?? "this line"}`}
                                style={{ width: 110 }}
                              />
                            </ActionForm>
                          )}
                        </td>
                        <td className="num">
                          {p ? (
                            <>
                              <span className="money">{money(custAmt)}</span>
                              <div className="small">{money(p.customer_unit_price)} each</div>
                            </>
                          ) : (
                            <span className="money">{"No price"}</span>
                          )}
                          {canSetPrice(l) && (
                            <ActionForm
                              action={setLinePrice.bind(null, wo.id, l.id)}
                              submitLabel="Set"
                              pendingLabel="..."
                              inline
                              buttonClass="btn btn-secondary btn-small"
                            >
                              <input
                                name="amount"
                                className="input"
                                inputMode="decimal"
                                required
                                placeholder="Customer price"
                                aria-label={`Customer price for ${item?.sku ?? "this line"}`}
                                style={{ width: 110 }}
                              />
                            </ActionForm>
                          )}
                        </td>
                        <td>{p ? PRICE_SOURCE_LABEL[p.price_source] ?? p.price_source : "-"}</td>
                        <td>
                          {p && <span className="tag">{TAX_CLASS_LABEL[p.tax_class] ?? p.tax_class}</span>}
                          <div className="small">{p ? taxLabel(p.tax_class, taxFlags) : "Non-taxable"}</div>
                        </td>
                        <td className="num money">{l.shop_unit_rate === null || !p ? "TBD" : money(round2(custAmt - shopAmt))}</td>
                        {removeColumn && (
                          <td>
                            {isPerLine(l) && perLineOpen ? (
                              <ActionForm
                                action={removePassThroughLine.bind(null, wo.id, l.id)}
                                submitLabel="Remove"
                                pendingLabel="..."
                                buttonClass="remove"
                                confirmText="Remove this line from the work order?"
                              />
                            ) : (
                              !linesLocked && (
                                <ActionForm
                                  action={removeLine.bind(null, wo.id, l.id)}
                                  submitLabel="Remove"
                                  pendingLabel="..."
                                  buttonClass="remove"
                                  confirmText="Remove this line from the work order?"
                                />
                              )
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                  {deductions.map((d) => (
                    <tr key={d.kind}>
                      <td>
                        <b>Shipping deduction</b>
                        <div className="small">{deductionLabel(d)}</div>
                        <span className="tag">Automatic on shipped orders, not on the customer invoice</span>
                      </td>
                      <td className="num">{d.filters}</td>
                      <td className="num">
                        <span className="money">{tbd ? "TBD" : money(d.amount)}</span>
                        <div className="small">{money(d.unit_amount)} each</div>
                      </td>
                      <td className="num">-</td>
                      <td>Automatic</td>
                      <td>
                        <div className="small">Not invoiced</div>
                      </td>
                      <td className="num money">{tbd ? "TBD" : money(-d.amount)}</td>
                      {removeColumn && <td />}
                    </tr>
                  ))}
                  {lines.length > 0 && (
                    <tr>
                      <td colSpan={2}>
                        <b>Totals</b>
                      </td>
                      <td className="num money">{tbd ? "TBD" : money(shopTotal)}</td>
                      <td className="num money">{priceMissing ? "TBD" : money(subtotal)}</td>
                      <td colSpan={2} />
                      <td className="num money">{tbd || priceMissing ? "TBD" : money(round2(subtotal - shopTotal))}</td>
                      {removeColumn && <td />}
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {internal && shop && !inHouse && (
              <div style={{ marginTop: 8 }}>
                {creditLock ? (
                  <p className="small">
                    <b>Shipping credit from shop: {internal.shop_shipping_credit ? "on" : "off"}.</b> {creditLock}
                  </p>
                ) : (
                  <ShippingCreditForm woId={wo.id} on={internal.shop_shipping_credit} idSuffix="lines" />
                )}
              </div>
            )}
            {!linesLocked ? (
              <ActionForm action={addLine.bind(null, wo.id)} submitLabel="+ Add Item" inline resetOnSuccess buttonClass="btn btn-secondary" className="summarybox" >
                <div style={{ flex: "1 1 260px" }}>
                  <label className="small" htmlFor="line-item">
                    Catalog item
                  </label>
                  <FormSearchSelect
                    id="line-item"
                    name="catalog_item_id"
                    options={catalogOptions}
                    required
                    placeholder="Type SKU, name or OE number..."
                    limit={150}
                  />
                </div>
                <div style={{ width: 90 }}>
                  <label className="small" htmlFor="line-qty">
                    Qty
                  </label>
                  <input id="line-qty" name="qty" className="input" type="number" min="0.01" step="any" defaultValue="1" required />
                </div>
                {inHouse && (
                  <div style={{ width: 150 }}>
                    <label className="small" htmlFor="line-cds-cost">
                      CDS cost each
                    </label>
                    <input
                      id="line-cds-cost"
                      name="cds_cost"
                      className="input"
                      type="number"
                      min="0"
                      step="0.01"
                      placeholder="From catalog"
                      title="What CDS paid for one. Leave empty to use the CDS cost from the catalog."
                    />
                  </div>
                )}
              </ActionForm>
            ) : (
              <p className="small">
                {wo.status === "cancelled"
                  ? "Lines are fixed: the order is cancelled."
                  : invoiceLockedNow || wo.status === "invoiced"
                    ? "Lines are fixed once the order is invoiced."
                    : "Lines are fixed: the shop's bill is in QuickBooks."}
              </p>
            )}
            {perLineOpen &&
              perLineItems.map((item) => (
                <ActionForm
                  key={item.id}
                  action={addPassThroughLine.bind(null, wo.id, item.id)}
                  submitLabel={`+ Add ${item.name}`}
                  inline
                  resetOnSuccess
                  buttonClass="btn btn-secondary"
                  className="summarybox"
                >
                  <div style={{ flex: "1 1 260px" }}>
                    <label className="small" htmlFor={`pass-desc-${item.id}`}>
                      {item.name} (only when the shop&apos;s invoice includes it)
                    </label>
                    <input
                      id={`pass-desc-${item.id}`}
                      name="description"
                      className="input"
                      required
                      maxLength={500}
                      placeholder="What the shop's invoice lists, e.g. bolts and nuts for the kit"
                    />
                  </div>
                  <div style={{ width: 130 }}>
                    <label className="small" htmlFor={`pass-amount-${item.id}`}>
                      Amount on invoice
                    </label>
                    <input
                      id={`pass-amount-${item.id}`}
                      name="amount"
                      className="input"
                      inputMode="decimal"
                      required
                      placeholder="0.00"
                    />
                  </div>
                </ActionForm>
              ))}
            {perLineOpen && pricedItems.length > 0 && (
              <ActionForm
                action={addPricedLine.bind(null, wo.id)}
                submitLabel="+ Add Item"
                inline
                resetOnSuccess
                buttonClass="btn btn-secondary"
                className="summarybox"
              >
                <div style={{ flex: "1 1 200px" }}>
                  <label className="small" htmlFor="priced-item">
                    Priced on this order
                  </label>
                  <select id="priced-item" name="catalog_item_id" className="input" required defaultValue="">
                    <option value="" disabled>
                      Choose...
                    </option>
                    {pricedItems.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.sku} - {c.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div style={{ flex: "1 1 180px" }}>
                  <label className="small" htmlFor="priced-desc">
                    Description (optional)
                  </label>
                  <input id="priced-desc" name="description" className="input" maxLength={500} placeholder="e.g. part number" />
                </div>
                <div style={{ width: 120 }}>
                  <label className="small" htmlFor="priced-amount">
                    Customer price
                  </label>
                  <input id="priced-amount" name="amount" className="input" inputMode="decimal" placeholder="No price yet" />
                </div>
                <div style={{ width: 120 }}>
                  <label className="small" htmlFor="priced-rate">
                    {rateLabel}
                  </label>
                  <input id="priced-rate" name="shop_rate" className="input" inputMode="decimal" placeholder="TBD" />
                </div>
              </ActionForm>
            )}
          </section>

          <section className="section">
            <h3>Extra work requests</h3>
            {requests.length === 0 ? (
              <p className="small">The shop has not asked for extra work on this order.</p>
            ) : (
              requests.map((r) => {
                const item = one(r.catalog_items);
                const d = one(r.authorization_decisions);
                return (
                  <div key={r.id} className={`authCard ${r.status}`}>
                    <div className="row between">
                      <b>
                        Request #{r.seq}: {item?.sku} {item?.name} × {r.qty}
                      </b>
                      <span className={`badge ${r.status}`}>{r.status.charAt(0).toUpperCase() + r.status.slice(1)}</span>
                    </div>
                    <p style={{ margin: "6px 0" }}>{r.note}</p>
                    <div className="small">
                      Requested {dateTime(r.requested_at)} • {CUSTOMER_APPROVAL_LABEL[r.customer_approval] ?? r.customer_approval}
                      {d?.customer_approved_by_name ? ` by ${d.customer_approved_by_name}` : ""}
                      {r.decided_at ? ` • Decided ${dateTime(r.decided_at)}` : ""}
                    </div>
                    {d?.decision_note && <div className="small">CDS note: {d.decision_note}</div>}
                    {r.status === "pending" && (
                      <div className="grid2" style={{ marginTop: 10, gap: 12 }}>
                        <ActionForm action={decideAuthorization.bind(null, wo.id, r.id, true)} submitLabel="Approve" pendingLabel="Approving...">
                          <div className="field">
                            <label htmlFor={`appr-by-${r.id}`}>
                              Customer approved by <span className="req">*</span>
                            </label>
                            <input id={`appr-by-${r.id}`} name="customer_approved_by" className="input" required maxLength={200} placeholder="Name at the customer" />
                          </div>
                          <div className="field">
                            <label htmlFor={`appr-note-${r.id}`}>Note (CDS only)</label>
                            <input id={`appr-note-${r.id}`} name="decision_note" className="input" maxLength={2000} />
                          </div>
                        </ActionForm>
                        <ActionForm
                          action={decideAuthorization.bind(null, wo.id, r.id, false)}
                          submitLabel="Decline"
                          pendingLabel="Declining..."
                          buttonClass="btn btn-danger"
                        >
                          <div className="field">
                            <label htmlFor={`decl-note-${r.id}`}>Reason (optional, CDS only)</label>
                            <input id={`decl-note-${r.id}`} name="decision_note" className="input" maxLength={2000} />
                          </div>
                        </ActionForm>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </section>

          <section className="section" id="attachments">
            <h3>Photos &amp; attachments</h3>
            {attachments.length === 0 ? (
              <p className="small">No files on this work order.</p>
            ) : (
              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>File</th>
                      <th>Category</th>
                      <th>Component</th>
                      <th>Added by</th>
                      <th>Shop</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {attachments.map((a) => {
                      const url = signed.get(a.storage_path);
                      const uploader = one(a.profiles);
                      const isImage = (a.mime_type ?? "").startsWith("image/");
                      return (
                        <tr key={a.id}>
                          <td className={wrapCell(a.file_name, a.note)}>
                            {url && isImage && (
                              <a href={url} target="_blank" rel="noreferrer">
                                {/* Signed storage URLs expire, so next/image caching does not fit here. */}
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img src={url} alt={a.file_name} loading="lazy" className="thumb" style={{ width: 96, height: 64, display: "block", marginBottom: 4 }} />
                              </a>
                            )}
                            <b>{a.file_name}</b>
                            {a.note && <div className="small">{a.note}</div>}
                          </td>
                          <td>{ATTACHMENT_CATEGORY_LABEL[a.category] ?? a.category}</td>
                          <td>{a.component_id ? compName.get(a.component_id) ?? "-" : "-"}</td>
                          <td>
                            <div>{uploaderLabel(uploader, one(a.affiliates)?.display_name ?? null)}</div>
                            <span className="small nowrap">{dateTime(a.uploaded_at)}</span>
                          </td>
                          <td>
                            <div>{a.shop_visible ? <span className="tag blue">shop sees this</span> : <span className="tag">CDS only</span>}</div>
                            <ActionForm
                              action={setAttachmentShopVisible.bind(null, wo.id, a.id, !a.shop_visible)}
                              submitLabel={a.shop_visible ? "Make CDS only" : "Let shop see"}
                              pendingLabel="..."
                              buttonClass="btn"
                            />
                          </td>
                          <td>
                            {url ? (
                              <a className="link" href={url} target="_blank" rel="noreferrer">
                                Open
                              </a>
                            ) : (
                              <span className="small">Unavailable</span>
                            )}
                            <ActionForm
                              action={removeCdsAttachment.bind(null, wo.id, a.id)}
                              submitLabel="Remove"
                              pendingLabel="..."
                              buttonClass="remove"
                              confirmText={cdsRemoveConfirm(a.file_name, photoLeftFor(a.id, attachments, components, wo.status))}
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
            <p className="small">Links expire after 10 minutes. Reload the page for fresh links.</p>
            <h4 style={{ marginTop: 14 }}>Add photos or files</h4>
            <AttachmentForm
              workOrderId={wo.id}
              components={components.map((c) => ({ id: c.id, label: compName.get(c.id) ?? c.component_type }))}
              actions={{ prepare: prepareCdsUpload, register: registerCdsUpload }}
              variant="cds"
            />
          </section>

          <section className="section" id="internal-notes">
            <h3>Internal notes</h3>
            <p className="small">Only CDS staff see these notes. Shops never do.</p>
            {internalNotesRes.error && <div className="notice danger">Internal notes could not be loaded. Reload the page.</div>}
            <ActionMessageGroup>
              <NotesList
                notes={internalNotes}
                actions={(n) =>
                  n.id === ORDER_CREATED_NOTE_ID ? null : (
                    <ActionForm
                      action={deleteInternalNote.bind(null, wo.id, n.id)}
                      submitLabel="Delete"
                      pendingLabel="..."
                      buttonClass="remove"
                      confirmText="Delete this internal note?"
                    />
                  )
                }
              />
              <ActionForm action={addInternalNote.bind(null, wo.id)} submitLabel="Add internal note" pendingLabel="Adding..." resetOnSuccess>
                <div className="field" style={{ marginTop: 10 }}>
                  <label htmlFor="internal-note-body">New internal note (CDS only)</label>
                  <textarea id="internal-note-body" name="body" rows={3} maxLength={NOTE_MAX_LENGTH} required />
                </div>
              </ActionForm>
            </ActionMessageGroup>
          </section>

          <section className="section" id="notes">
            <h3>Notes (shop can see)</h3>
            <p className="small">
              Shared with the assigned shop: they see these notes and can add their own. For CDS-only notes use Internal notes.
            </p>
            {notesRes.error && <div className="notice danger">Notes could not be loaded. Reload the page.</div>}
            <ActionMessageGroup>
              <NotesList
                notes={notes}
                actions={(n) => (
                  <ActionForm
                    action={deleteNote.bind(null, wo.id, n.id)}
                    submitLabel="Delete"
                    pendingLabel="..."
                    buttonClass="remove"
                    confirmText="Delete this note? The shop will no longer see it."
                  />
                )}
              />
              <ActionForm action={addNote.bind(null, wo.id)} submitLabel="Add note" pendingLabel="Adding..." resetOnSuccess>
                <div className="field" style={{ marginTop: 10 }}>
                  <label htmlFor="note-body">New note (the shop sees it)</label>
                  <textarea id="note-body" name="body" rows={3} maxLength={NOTE_MAX_LENGTH} required />
                </div>
              </ActionForm>
            </ActionMessageGroup>
          </section>

          <section className="section">
            <h3>History</h3>
            {events.length === 0 ? (
              <p className="small">No history yet.</p>
            ) : (
              <div style={{ display: "grid", gap: 8 }}>
                {events.map((e) => (
                  <div key={e.id} className="row" style={{ alignItems: "flex-start", gap: 12 }}>
                    <span className="small nowrap" style={{ minWidth: 150 }}>
                      {dateTime(e.at)}
                    </span>
                    <span style={{ flex: 1 }}>
                      {e.message}
                      {e.to_status && <span className="small"> ({STATUS_LABEL[e.to_status]})</span>}
                    </span>
                    <span className="small nowrap">{historyActor(e.actor)}</span>
                    {e.shop_visible && <span className="tag blue">shop sees this</span>}
                  </div>
                ))}
              </div>
            )}
          </section>
          {wo.affiliate_id && !inHouse && <ShopEmailHistory workOrderId={wo.id} />}
          {profile.can_delete_work_orders && (
            <section className="section" id="delete-work-order">
              <h3>Delete work order</h3>
              <p className="small">
                Deletes this order and everything on it: lines, shipments, labels, notes, files and history. Use it for test orders
                or orders entered twice. It does not change QuickBooks{qbInvoice ? "; void the invoice in QuickBooks" : ""}.
              </p>
              <ActionForm
                action={deleteWorkOrder.bind(null, wo.id)}
                submitLabel={`Delete ${woLabel(wo.wo_number)}`}
                pendingLabel="Deleting..."
                buttonClass="btn btn-secondary"
                confirmText={deleteConfirmText({ woNumber: wo.wo_number, qbInvoice })}
              />
            </section>
          )}
        </div>

        {/* ---------------------------------------------------------- right column */}
        <div>
          {inReview && (
            <section className={`section panel-review`} style={{ marginTop: 0, ...(declined ? { borderColor: "#f0b8b2", background: "#fff5f4" } : {}) }}>
              <h3>{declined ? "Declined by shop" : "Review & Dispatch"}</h3>
              <p className="small" style={{ color: declined ? "#a1261d" : "#7a5200" }}>
                <b>{declined ? "Decline reason:" : "Why review is required:"}</b>{" "}
                {internal?.review_reason ?? (declined ? "No reason recorded." : "Every new order is reviewed by CDS before dispatch.")}
              </p>
              <p className="small">The affiliate cannot see this work order until CDS resolves the exception and dispatches it.</p>
              {lines.length === 0 && <div className="notice warning">Add at least one service or part before dispatch.</div>}
              <ActionForm
                action={dispatchWorkOrder.bind(null, wo.id)}
                saveFirst={{ formId: "edit-order-form", action: updateWorkOrderFields.bind(null, wo.id) }}
                submitLabel="Approve & Dispatch to Affiliate"
                pendingLabel="Dispatching..."
              >
                <div className="field">
                  <label htmlFor="dispatch-shop">Shop</label>
                  <FormSearchSelect
                    id="dispatch-shop"
                    name="affiliate_id"
                    options={shopOptions}
                    defaultValue={defaultShop}
                    required
                    placeholder="Type shop name, city or state..."
                    limit={150}
                  />
                </div>
              </ActionForm>
            </section>
          )}

          {inReview && (
            <section className="section">
              <h3>Edit order</h3>
              <ActionForm id="edit-order-form" action={updateWorkOrderFields.bind(null, wo.id)} submitLabel="Save Changes">
                <div className="grid2" style={{ gap: 10 }}>
                  <div className="field">
                    <label htmlFor="edit-unit">
                      Unit # <span className="req">*</span>
                    </label>
                    <input id="edit-unit" name="unit_number" className="input" defaultValue={wo.unit_number ?? ""} required maxLength={100} />
                  </div>
                  <div className="field">
                    <label htmlFor="edit-po">PO #</label>
                    <input id="edit-po" name="po_number" className="input" defaultValue={wo.po_number ?? ""} maxLength={100} />
                  </div>
                  <div className="field">
                    <label htmlFor="edit-part-number">Part #</label>
                    <input id="edit-part-number" name="customer_part_number" className="input" defaultValue={wo.customer_part_number ?? ""} maxLength={200} />
                  </div>
                  <div className="field">
                    <label htmlFor="edit-customer-manufacturer">Manufacturer (customer)</label>
                    <input id="edit-customer-manufacturer" name="customer_manufacturer" className="input" defaultValue={wo.customer_manufacturer ?? ""} maxLength={100} />
                  </div>
                </div>
                {editLoadError && <div className="notice danger">Could not load customers and locations: {editLoadError}</div>}
                <OrderLocationFields
                  customers={editCustomers}
                  locations={editLocations}
                  candidateIds={candidateIds}
                  initial={{
                    customerId: wo.customer_id,
                    locationId: wo.location_id,
                    locationLabel: wo.location_label,
                    siteAddress: wo.site_address ?? "",
                    requestType: wo.request_type,
                    fulfillment: wo.fulfillment,
                  }}
                />
                <div className="field">
                  <label htmlFor="edit-work">
                    Requested work <span className="req">*</span>
                  </label>
                  <textarea id="edit-work" name="requested_work" rows={3} defaultValue={wo.requested_work} required maxLength={2000} />
                </div>
              </ActionForm>
            </section>
          )}

          {showInvoice && (
            <InvoicePanel woId={wo.id} status={wo.status} qbo={qbo} invoice={invoice} loadError={invoiceLoadError} />
          )}
          <ShopBillPanel
            woId={wo.id}
            status={wo.status}
            state={shopBill}
            loadError={shopBillLoadError}
            shippingCredit={creditInBillPanel ? internal!.shop_shipping_credit : null}
          />

          <section className="section">
            <h3>Status</h3>
            <div className="row" style={{ marginBottom: 10 }}>
              <StatusBadge status={wo.status} />
              {wo.delivered_at && <span className="small">Delivered {dateTime(wo.delivered_at)}</span>}
            </div>
            <div style={{ display: "grid", gap: 10 }}>
              {wo.status === "completed" && (
                <ActionForm action={setStatus.bind(null, wo.id, "delivered")} submitLabel="Mark Delivered" buttonClass="btn btn-secondary" />
              )}
              {(wo.status === "completed" || wo.status === "delivered") && (
                <ActionForm action={setStatus.bind(null, wo.id, "ready_to_invoice")} submitLabel="Ready to Invoice" />
              )}
              {wo.status === "awaiting_acceptance" && (
                <ActionForm
                  action={setStatus.bind(null, wo.id, "pending_review")}
                  submitLabel="Send back to review"
                  buttonClass="btn btn-secondary"
                  confirmText="Take this order back from the shop and return it to review?"
                />
              )}
              {!invoiceLockedNow && wo.status !== "cancelled" && (
                <details>
                  <summary className="small link">Cancel work order</summary>
                  <ActionForm
                    action={setStatus.bind(null, wo.id, "cancelled")}
                    submitLabel="Cancel Work Order"
                    pendingLabel="Cancelling..."
                    buttonClass="btn btn-danger"
                    confirmText="Cancel this work order? The shop will see that it was cancelled."
                  >
                    <div className="field" style={{ marginTop: 8 }}>
                      <label htmlFor="cancel-note">Reason (optional)</label>
                      <input id="cancel-note" name="note" className="input" maxLength={2000} />
                    </div>
                  </ActionForm>
                </details>
              )}
              {["accepted", "picked_up", "in_process"].includes(wo.status) && (
                <p className="small">The shop moves this order forward. CDS can act again once the shop completes it.</p>
              )}
              <div style={{ flex: "1 1 180px" }}>
                <label className="small" htmlFor="internal-status">
                  Internal status (CDS only)
                </label>
                <ListInternalStatusSelect id="internal-status" className="input" woId={wo.id} value={internal?.internal_status ?? null} />
              </div>
            </div>
          </section>

          <section className="section">
            <h3>Customer invoice &amp; tax</h3>
            <div className="summarybox">
              {!invoiceLockedNow && customerShipping && (
                <div className="summaryrow">
                  <span>
                    Shipping (
                    {customerShipping.gesiAmount > 0 && customerShipping.boxAmount > 0
                      ? "Shipping box and Shipping & Handling Fee (G)"
                      : customerShipping.gesiAmount > 0
                        ? "QuickBooks item Shipping & Handling Fee (G)"
                        : "QuickBooks Shipping box"}
                    {customerShipping.overrideAmount !== null ? ", set by hand" : ""})
                  </span>
                  <b className="money">{money(customerShipping.amount)}</b>
                </div>
              )}
              <div className="summaryrow">
                <span>Subtotal</span>
                <b className="money">{priceMissing ? "TBD" : money(fin?.customer_from_invoice ? fin.customer_subtotal : subtotal)}</b>
              </div>
              <div className="summaryrow">
                <span>Taxable amount</span>
                <b className="money">{priceMissing ? "TBD" : money(taxable)}</b>
              </div>
              <div className="summaryrow">
                <span>{taxView.taxLabel}</span>
                <b className="money">{priceMissing ? "TBD" : taxView.tax === null ? taxView.taxText : money(taxView.tax)}</b>
              </div>
              <div className="summaryrow">
                <span>{taxView.totalLabel}</span>
                <b className="money">{priceMissing ? "TBD" : taxView.total === null ? taxView.totalText : money(taxView.total)}</b>
              </div>
              <div className="summaryrow">
                <span>{shopPayableLabel(inHouse)}</span>
                <b className="money">{tbd ? "TBD" : money(fin?.shop_subtotal ?? shopTotal)}</b>
              </div>
              <div className="summaryrow">
                <span>Gross margin (before tax)</span>
                <b className="money">{tbd || priceMissing ? "TBD" : money(fin?.margin)}</b>
              </div>
            </div>
            {taxView.note && <p className="small">{taxView.note}</p>}
            {!invoiceLockedNow && customerShipping && (
              <div style={{ marginTop: 12 }}>
                <p className="small">
                  {customerShipping.overrideAmount !== null
                    ? `Shipping set by hand to ${money(customerShipping.overrideAmount)}. ${automaticShippingText(customerShipping, customer?.name ?? "the customer")}`
                    : automaticShippingText(customerShipping, customer?.name ?? "the customer")}{" "}
                  It goes in the Shipping box of the QuickBooks invoice (GESi filters sold: on the item Shipping & Handling Fee (G), where an amount set by hand goes too); 0 means no shipping on the invoice.
                </p>
                <ActionForm
                  action={updateCustomerShipping.bind(null, wo.id, "set")}
                  submitLabel="Save shipping"
                  buttonClass="btn btn-secondary"
                  inline
                >
                  <label className="small" htmlFor="customer-shipping">
                    Shipping charge ($)
                  </label>
                  <input
                    id="customer-shipping"
                    name="amount"
                    className="input"
                    inputMode="decimal"
                    required
                    defaultValue={customerShipping.amount.toFixed(2)}
                    style={{ maxWidth: 120 }}
                  />
                </ActionForm>
                {customerShipping.overrideAmount !== null && (
                  <ActionForm
                    action={updateCustomerShipping.bind(null, wo.id, "auto")}
                    submitLabel={`Back to automatic (${money(customerShipping.automaticAmount)})`}
                    buttonClass="btn btn-secondary btn-small"
                  />
                )}
              </div>
            )}
            {customerTaxExempt && (
              <div className="notice">
                {TAX_FROZEN_STATUSES.includes(taxStatus) ? (
                  <>No sales tax on this order: {customer?.name ?? "the customer"} was tax exempt when it was {taxStatus}.</>
                ) : (
                  <>
                    {customer?.name ?? "This customer"} is tax exempt: no sales tax on this order, and every line is invoiced
                    as non-taxable in QuickBooks. The exemption is set on the customer.
                  </>
                )}
              </div>
            )}
            {internal && !customerTaxExempt && (
              <ActionForm action={updateTax.bind(null, wo.id)} submitLabel="Save Tax Settings" buttonClass="btn btn-secondary" disabled={invoiceLockedNow}>
                <div className="field" style={{ marginTop: 12 }}>
                  <label htmlFor="tax-rate">Sales tax rate (%)</label>
                  <input id="tax-rate" name="tax_rate" className="input" type="number" min="0" max="99.999" step="0.001" defaultValue={rate} />
                  <div className="small" style={{ marginTop: 5 }}>
                    {internal.tax_jurisdiction ? `Jurisdiction: ${internal.tax_jurisdiction}` : "No jurisdiction recorded."}
                    {internal.tax_source ? ` • Source: ${internal.tax_source.replace(/_/g, " ")}` : ""}
                  </div>
                </div>
                <div className="field" style={{ display: "grid", gap: 6 }}>
                  <label className="row" style={{ gap: 8, fontWeight: 600 }}>
                    <input type="checkbox" name="tax_parts" defaultChecked={internal.tax_parts} style={{ width: "auto" }} /> Tax parts
                  </label>
                  <label className="row" style={{ gap: 8, fontWeight: 600 }}>
                    <input type="checkbox" name="tax_labor" defaultChecked={internal.tax_labor} style={{ width: "auto" }} /> Tax labor / services
                  </label>
                  <label className="row" style={{ gap: 8, fontWeight: 600 }}>
                    <input type="checkbox" name="tax_shipping" defaultChecked={internal.tax_shipping} style={{ width: "auto" }} /> Tax shipping
                  </label>
                </div>
              </ActionForm>
            )}
            <p className="small">
              Tax is set per work order so customer locations can follow different rules. Shipping is taxed separately from
              labor and services.
            </p>
          </section>
        </div>
      </div>
    </>
  );
}
