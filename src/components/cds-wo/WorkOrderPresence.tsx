"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { browserClient } from "@/components/shop/browserClient";
import {
  changeWarning,
  changeWarningText,
  otherViewers,
  presenceEntries,
  viewersText,
  type ChangeState,
  type Viewer,
} from "@/lib/wo-presence";

const POLL_MS = 15_000;

/**
 * Warns when someone else works on the same work order (Sarah, CDS, 2026-12-03): who else has
 * the page open, and whether someone else saved the order after this page was loaded.
 *
 * Presence uses a public Realtime channel keyed by the work order id (no table access, no
 * migration); its payload is only the profile id and name. If Realtime does not connect, the
 * presence line is simply not shown. The change check polls ./changes while the tab is visible.
 */
export function WorkOrderPresence({
  workOrderId,
  selfId,
  selfName,
  baselineUpdatedAt,
  baselineEventAt,
}: {
  workOrderId: string;
  selfId: string;
  selfName: string;
  /** work_orders.updated_at when the page was rendered. */
  baselineUpdatedAt: string | null;
  /** Time of the latest History line when the page was rendered. */
  baselineEventAt: string | null;
}) {
  const router = useRouter();
  const [viewers, setViewers] = useState<Viewer[]>([]);
  const [latest, setLatest] = useState<ChangeState | null>(null);

  useEffect(() => {
    let client: ReturnType<typeof browserClient>;
    try {
      client = browserClient();
    } catch {
      return;
    }
    const channel = client.channel(`wo:${workOrderId}`, { config: { presence: { key: selfId } } });
    channel
      .on("presence", { event: "sync" }, () => {
        setViewers(presenceEntries(channel.presenceState() as Record<string, unknown[]>));
      })
      .subscribe((status: string) => {
        if (status === "SUBSCRIBED") {
          channel.track({ id: selfId, name: selfName }).catch(() => {});
        } else {
          setViewers([]);
        }
      });
    return () => {
      setViewers([]);
      client.removeChannel(channel).catch(() => {});
    };
  }, [workOrderId, selfId, selfName]);

  useEffect(() => {
    let stopped = false;
    async function poll() {
      if (document.visibilityState !== "visible") return;
      try {
        const res = await fetch(`/cds/work-orders/${workOrderId}/changes`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json()) as ChangeState;
        if (!stopped) setLatest(data);
      } catch {
        // Best effort: try again on the next tick.
      }
    }
    const timer = setInterval(poll, POLL_MS);
    const onVisible = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [workOrderId]);

  const openText = viewersText(otherViewers(viewers, selfId));
  // The baseline comes from the server props, so after your own save (or Refresh) the page
  // re-renders with a new baseline and an older poll result no longer warns.
  const warning = latest
    ? changeWarning({ updatedAt: baselineUpdatedAt, eventAt: baselineEventAt }, latest, selfId)
    : null;

  if (!openText && !warning) return null;
  return (
    <div className="notice warning" role="status" style={{ marginTop: 12 }}>
      {openText && <div>{openText}.</div>}
      {warning && (
        <div className="row" style={{ marginTop: openText ? 8 : 0 }}>
          <span>{changeWarningText(warning)}</span>
          <button type="button" className="btn btn-secondary" onClick={() => router.refresh()}>
            Refresh
          </button>
        </div>
      )}
    </div>
  );
}
