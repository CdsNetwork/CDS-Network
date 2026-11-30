-- The sold filter shipping credit stays on a shop bill that was created with it (Sarah, CDS,
-- 2026-11-30: WO 102412, QuickBooks bill 10475 was created for $985.00, the shop's $1,000 minus
-- the $15 credit; afterwards the order showed no credit and the bill panel asked CDS to change
-- the bill in QuickBooks to $1,000.00).
--
-- 20261119140000_shipping_deduction_sold_filters.sql counts the filters sold on an order
-- without components only while its shop bill is not in QuickBooks, so that bills created
-- before that rule (which had no credit) are not changed. But the same test also removes the
-- credit from every bill created after the rule, which did include it.
--
-- Now an existing shop bill removes the sold filter credit only when it was created without
-- it: private.wo_shop_bill_without_sold_filter_credit(order) is true when the order's shop
-- bill is in QuickBooks (private.wo_has_shop_bill) and no bill record shows it was created
-- at or after the moment the rule went live on production. qbo_shop_bills stores no copy of
-- the bill's lines, so the creation time (bill_created_at, set by public.qbo_finish_shop_bill
-- when QuickBooks returns the bill) is the signal: from that moment on every bill was built
-- from the view with the credit (the shop bill builder reads it before the bill exists).
--
-- Go-live: r54 (internal QA record 2026-11-18-r54) was committed at 2026-11-18 22:26:14 UTC
-- and its production check (db push of 20261119140000, then deploy) was recorded by
-- 2026-11-18 22:44:38 UTC. The cutoff is the end of that window, so a bill created before the
-- rule never gains a credit it did not have; a bill created inside the window keeps today's
-- behaviour (no credit) and shows in the production check query of this change.
-- A bill known only from work_order_internal.qb_bill_id, or with no creation time, counts as
-- created without the credit (as today).
--
-- public.work_order_shop_deductions: the view of 20261119210000_shop_shipping_credit_toggle.sql
-- with only that test replaced; components branch, supplier direct, in-house shop and
-- private.wo_shop_shipping_credit unchanged. Same columns, so create or replace keeps its
-- grants and work_order_financials (which reads it) needs no change.
-- private.wo_has_shop_bill keeps its meaning for the other readers (credit flag lock, bill
-- approval, fulfillment changes).
-- Grants: no new public object, snapshot unchanged.

create function private.wo_shop_bill_without_sold_filter_credit(p_work_order uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select private.wo_has_shop_bill(p_work_order)
     and not exists (
       select 1 from public.qbo_shop_bills b
        where b.work_order_id = p_work_order
          and b.qb_bill_id is not null
          and b.bill_created_at >= timestamptz '2026-11-18 22:44:38+00'
     )
$$;
revoke all on function private.wo_shop_bill_without_sold_filter_credit(uuid) from public;
grant execute on function private.wo_shop_bill_without_sold_filter_credit(uuid) to authenticated, service_role;

comment on function private.wo_shop_bill_without_sold_filter_credit(uuid) is
  'True when the order''s shop bill is in QuickBooks and was created before the sold filter shipping credit went live on production (2026-11-18 22:44:38 UTC), or with no recorded creation time: that bill has no sold filter credit and keeps none (public.work_order_shop_deductions).';

create or replace view public.work_order_shop_deductions with (security_invoker = true) as
select
  w.id as work_order_id,
  'filter_shipping'::text as kind,
  f.filters::integer as filters,
  (-private.shop_shipping_deduction_per_filter())::numeric(12,2) as unit_amount,
  (-private.shop_shipping_deduction_per_filter() * f.filters)::numeric(12,2) as amount
from public.work_orders w
join public.affiliates a on a.id = w.affiliate_id
cross join lateral (
  select count(*) as parts
  from public.work_order_components c
  where c.work_order_id = w.id
    and (c.affiliate_id = w.affiliate_id or c.affiliate_id is null)
) p
cross join lateral (
  select case
    when p.parts > 0 then case when w.fulfillment = 'shipping' then p.parts else 0 end
    when w.fulfillment in ('shipping', 'supplier_direct') and not private.wo_shop_bill_without_sold_filter_credit(w.id)
      then (select s.filters + s.gesi_filters from private.wo_sold_filters(w.id) s)
    else 0
  end as filters
) f
where not a.is_in_house
  and f.filters > 0
  and private.wo_shop_shipping_credit(w.id);

comment on view public.work_order_shop_deductions is
  'Automatic deductions on the shop''s bill: $15 (private.shop_shipping_deduction_per_filter) per part shipped on shipped orders, not for the in-house shop, and not when CDS turned the credit off on the order (work_order_internal.shop_shipping_credit false). Parts = the DPF, DOC, SCR and EGR cooler components of the order''s shop on shipping orders; when there are none, the filters sold (private.wo_sold_filters, GESi included) on shipping or supplier direct orders, except when the shop bill in QuickBooks was created before that rule (private.wo_shop_bill_without_sold_filter_credit). Computed, never stored.';
