// Work order History on the CDS page: who made each change (Sarah, CDS, 2026-12-02).
// public.work_order_events.actor_id is the signed-in person; it is empty when the portal made
// the change itself (intake emails, QuickBooks bills, background jobs).

// The profiles foreign key is named so the embed stays unambiguous if another path to
// profiles is added later (an ambiguous profiles embed broke this page in r66).
export const EVENT_SELECT =
  "id, at, message, shop_visible, to_status, actor:profiles!work_order_events_actor_id_fkey(full_name)";

type Actor = { full_name: string | null } | null | undefined;

export function historyActor(actor: Actor | Actor[]): string {
  const one = Array.isArray(actor) ? actor[0] : actor;
  const name = one?.full_name?.trim();
  return name || "automatic";
}
