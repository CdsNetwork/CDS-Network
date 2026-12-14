-- A note CDS leaves on an order reaches the shop also after the shop completed the job:
-- delivered, ready_to_invoice and invoiced (Sarah 2026-12-14). Never for cancelled, rejected or
-- pending review orders. The sender (WAITING.note in src/lib/shop-email-run.ts) has the same list.
create or replace function private.shop_email_note() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.profiles p where p.id = new.author_id and p.kind = 'cds') then
    perform private.queue_shop_email(
      new.work_order_id, 'note', 'note:' || new.id, new.id,
      array['awaiting_acceptance', 'accepted', 'picked_up', 'in_process', 'completed',
            'delivered', 'ready_to_invoice', 'invoiced']::public.wo_status[], new.affiliate_id);
  end if;
  return null;
end $$;
revoke all on function private.shop_email_note() from public;
