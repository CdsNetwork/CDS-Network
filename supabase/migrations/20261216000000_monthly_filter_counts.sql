-- Monthly counts (Ashley and Sarah, CDS, 2026-11-18 and 2026-12-16): how many filters each
-- shop did per month, counted in the month the job was invoiced. Filter sales count when the
-- QuickBooks item is on the income account "Filter Sales" (Ashley's list of filter items is
-- exactly those). The counting rules are in src/lib/monthly-counts.ts.
--
-- 1. qbo_item_income_accounts: the income account name of each QuickBooks item, written by
--    the hourly catalog sync (src/lib/qbo/catalog-sync.ts) with the service role. Its own
--    table, not a column of qbo_item_map, so the hourly refresh does not fill the change log.
--    Nobody signed in reads it; the function below does.
-- 2. public.filter_count_lines(from, to): the lines of the orders invoiced between two Pacific
--    dates (work_order_internal.invoiced_at), each with its id (for paging), the order's
--    shop and status, the item's SKU (a customer's own item gives the regular item's SKU),
--    the quantity and the income account of the
--    QuickBooks item the line is billed with (the customer's own link, else the link for all
--    customers, as the invoice picks it). CDS gets every shop; a shop gets only its own
--    orders (private.my_affiliate: an active shop login of an active shop); anyone else gets
--    an error. At most about a year per call. Security definer because shops cannot read
--    work_order_internal or the QuickBooks tables; it returns no prices.

create table public.qbo_item_income_accounts (
  qbo_item_id text primary key check (btrim(qbo_item_id) <> '' and char_length(qbo_item_id) <= 50),
  income_account text check (income_account is null or char_length(income_account) <= 500)
);
alter table public.qbo_item_income_accounts enable row level security;
revoke all on table public.qbo_item_income_accounts from public, anon, authenticated, service_role;
grant delete, insert, maintain, references, select, trigger, truncate, update on table public.qbo_item_income_accounts to service_role;

comment on table public.qbo_item_income_accounts is
  'Income account name of each QuickBooks item, refreshed by the hourly catalog sync. Monthly counts: a sale counts as a filter when its item is on "Filter Sales". Server only.';

create function public.filter_count_lines(p_from date, p_to date)
returns table (
  line_id uuid,
  work_order_id uuid,
  affiliate_id uuid,
  status public.wo_status,
  invoiced_at timestamptz,
  sku text,
  qty numeric,
  income_account text
)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_cds boolean := private.is_cds();
  v_shop uuid := private.my_affiliate();
begin
  if not v_cds and v_shop is null then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 370 then
    raise exception 'Pick a date range of at most a year' using errcode = 'P0001';
  end if;
  return query
  select l.id, w.id, w.affiliate_id, w.status, i.invoiced_at, coalesce(base.sku, c.sku), l.qty,
         (select a.income_account
            from public.qbo_item_map m
            left join public.qbo_item_income_accounts a on a.qbo_item_id = m.qbo_item_id
           where m.catalog_item_id = l.catalog_item_id
             and (m.customer_id = w.customer_id or m.customer_id is null)
           order by m.customer_id nulls last
           limit 1)
    from public.work_order_internal i
    join public.work_orders w on w.id = i.work_order_id
    join public.work_order_lines l on l.work_order_id = w.id
    join public.catalog_items c on c.id = l.catalog_item_id
    left join public.catalog_items base on base.id = c.variant_of
   where i.invoiced_at >= (p_from::timestamp at time zone 'America/Los_Angeles')
     and i.invoiced_at < ((p_to + 1)::timestamp at time zone 'America/Los_Angeles')
     and w.affiliate_id is not null
     and (v_cds or w.affiliate_id = v_shop);
end $$;
revoke all on function public.filter_count_lines(date, date) from public, anon, authenticated, service_role;
grant execute on function public.filter_count_lines(date, date) to authenticated, service_role;

comment on function public.filter_count_lines(date, date) is
  'Monthly counts: lines of the orders invoiced between two Pacific dates (at most a year), with shop, status, SKU, quantity and the income account of the QuickBooks item. CDS: every shop; a shop: its own orders only. No prices.';
