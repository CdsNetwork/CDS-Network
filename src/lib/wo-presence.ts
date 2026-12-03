// A warning when more than one person works on a work order (Sarah, CDS, 2026-12-03): who
// else has the CDS work order page open (Supabase Realtime presence) and whether someone else
// saved the order after you opened it (polled change marker). Pure helpers, no I/O.

export type Viewer = { id: string; name: string };

/** The viewers in a Realtime presence state ({ key: [meta, ...] }); malformed metas are skipped. */
export function presenceEntries(state: Record<string, unknown[]>): Viewer[] {
  const out: Viewer[] = [];
  for (const metas of Object.values(state)) {
    for (const meta of metas ?? []) {
      if (!meta || typeof meta !== "object") continue;
      const { id, name } = meta as { id?: unknown; name?: unknown };
      if (typeof id !== "string" || !id) continue;
      out.push({ id, name: typeof name === "string" ? name : "" });
    }
  }
  return out;
}

/** Names of the other people who have the order open: yourself left out, one name per person, sorted. */
export function otherViewers(viewers: Viewer[], selfId: string): string[] {
  const byId = new Map<string, string>();
  for (const v of viewers) {
    if (v.id === selfId || byId.has(v.id)) continue;
    byId.set(v.id, v.name.trim() || "Someone");
  }
  return [...byId.values()].sort((a, b) => a.localeCompare(b));
}

/** "Ashley Schmidt also has this work order open", or null when nobody else has it open. */
export function viewersText(names: string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} also has this work order open`;
  const list = `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`;
  return `${list} also have this work order open`;
}

/** What the page showed when it was loaded: work_orders.updated_at and the latest History time. */
export type ChangeBaseline = { updatedAt: string | null; eventAt: string | null };

export type ChangeEvent = { at: string; actorId: string | null; actorName: string | null };

/** The order now: updated_at, the latest event, and the latest event not made by you. */
export type ChangeState = {
  updatedAt: string | null;
  lastEvent: ChangeEvent | null;
  lastOtherEvent: ChangeEvent | null;
};

export type ChangeWarning = { kind: "event"; name: string | null; at: string } | { kind: "changed" };

function time(value: string | null | undefined): number | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : t;
}

/** True when timestamp a is later than b (a missing b counts as earlier than anything). */
function newer(a: string | null | undefined, b: string | null | undefined): boolean {
  const ta = time(a);
  if (ta === null) return false;
  const tb = time(b);
  return tb === null || ta > tb;
}

export function changeBaseline(updatedAt: string | null, events: { at: string }[]): ChangeBaseline {
  let eventAt: string | null = null;
  for (const e of events) if (newer(e.at, eventAt)) eventAt = e.at;
  return { updatedAt, eventAt };
}

/**
 * Whether to warn that the order changed after you opened it. Your own saves never warn: a
 * History line by someone else (or by the portal itself) does; an updated_at change without
 * any new History line does too, unless your own History line came with it.
 */
export function changeWarning(baseline: ChangeBaseline, now: ChangeState, selfId: string): ChangeWarning | null {
  const other = now.lastOtherEvent;
  if (other && other.actorId !== selfId && newer(other.at, baseline.eventAt)) {
    return { kind: "event", name: other.actorName?.trim() || null, at: other.at };
  }
  if (newer(now.updatedAt, baseline.updatedAt) && !newer(now.lastEvent?.at, baseline.eventAt)) {
    return { kind: "changed" };
  }
  return null;
}

const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
  minute: "2-digit",
});

const REFRESH = "Refresh before you change anything.";

export function changeWarningText(w: ChangeWarning): string {
  if (w.kind === "changed") return `This work order changed after you opened it. ${REFRESH}`;
  const at = clock.format(new Date(w.at));
  if (!w.name) return `This work order changed automatically at ${at}. ${REFRESH}`;
  return `${w.name} saved a change at ${at}. ${REFRESH}`;
}
