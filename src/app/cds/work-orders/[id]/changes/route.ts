import { NextResponse } from "next/server";
import { isUuid } from "@/components/cds-wo/util";
import { requireCds } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { ChangeEvent, ChangeState } from "@/lib/wo-presence";

const EVENT_COLUMNS = "at, actor_id, actor:profiles!work_order_events_actor_id_fkey(full_name)";

type EventRow = {
  at: string;
  actor_id: string | null;
  actor: { full_name: string | null } | { full_name: string | null }[] | null;
};

function toEvent(row: EventRow | null): ChangeEvent | null {
  if (!row) return null;
  const actor = Array.isArray(row.actor) ? row.actor[0] : row.actor;
  return { at: row.at, actorId: row.actor_id, actorName: actor?.full_name ?? null };
}

/**
 * The latest change marker of one work order, polled by the CDS work order page to warn when
 * someone else saved the order after it was opened (@/lib/wo-presence). CDS staff only; reads
 * with the user's own client (RLS).
 */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const profile = await requireCds();
  const { id } = await params;
  if (!isUuid(id)) return NextResponse.json({ error: "Work order not found." }, { status: 404 });
  const supabase = await createClient();
  const events = () =>
    supabase.from("work_order_events").select(EVENT_COLUMNS).eq("work_order_id", id).order("at", { ascending: false }).limit(1);
  const [woRes, lastRes, otherRes] = await Promise.all([
    supabase.from("work_orders").select("updated_at").eq("id", id).maybeSingle(),
    events().maybeSingle(),
    // profile.id is the signed-in user's uuid, so it is safe inside the filter.
    events().or(`actor_id.is.null,actor_id.neq.${profile.id}`).maybeSingle(),
  ]);
  if (woRes.error || lastRes.error || otherRes.error) {
    return NextResponse.json({ error: "Changes could not be checked." }, { status: 500 });
  }
  if (!woRes.data) return NextResponse.json({ error: "Work order not found." }, { status: 404 });
  const state: ChangeState = {
    updatedAt: (woRes.data.updated_at as string | null) ?? null,
    lastEvent: toEvent(lastRes.data as unknown as EventRow | null),
    lastOtherEvent: toEvent(otherRes.data as unknown as EventRow | null),
  };
  return NextResponse.json(state, { headers: { "Cache-Control": "no-store" } });
}
