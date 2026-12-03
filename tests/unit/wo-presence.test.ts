import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  changeBaseline,
  changeWarning,
  changeWarningText,
  otherViewers,
  presenceEntries,
  viewersText,
  type ChangeState,
} from "@/lib/wo-presence";

// A warning when more than one person works on a work order (Sarah, CDS, 2026-12-03).
const ME = "11111111-1111-4111-8111-111111111111";
const ASHLEY = "22222222-2222-4222-8222-222222222222";
const SARAH = "33333333-3333-4333-8333-333333333333";
const CLYDE = "44444444-4444-4444-8444-444444444444";

describe("who else has the work order open", () => {
  it("names one other person", () => {
    const names = otherViewers([{ id: ASHLEY, name: "Ashley Schmidt" }], ME);
    expect(viewersText(names)).toBe("Ashley Schmidt also has this work order open");
  });

  it("names two other people", () => {
    const names = otherViewers(
      [
        { id: ASHLEY, name: "Ashley Schmidt" },
        { id: SARAH, name: "Sarah Duty" },
      ],
      ME,
    );
    expect(viewersText(names)).toBe("Ashley Schmidt and Sarah Duty also have this work order open");
  });

  it("names three or more people", () => {
    const names = otherViewers(
      [
        { id: SARAH, name: "Sarah Duty" },
        { id: CLYDE, name: "Clyde Stires" },
        { id: ASHLEY, name: "Ashley Schmidt" },
      ],
      ME,
    );
    expect(viewersText(names)).toBe("Ashley Schmidt, Clyde Stires and Sarah Duty also have this work order open");
  });

  it("leaves yourself out, also when you have it open in another tab", () => {
    const names = otherViewers(
      [
        { id: ME, name: "Me" },
        { id: ME, name: "Me" },
        { id: ASHLEY, name: "Ashley Schmidt" },
      ],
      ME,
    );
    expect(names).toEqual(["Ashley Schmidt"]);
  });

  it("shows nothing when nobody else has it open", () => {
    expect(viewersText(otherViewers([{ id: ME, name: "Me" }], ME))).toBeNull();
    expect(viewersText([])).toBeNull();
  });

  it("lists a person with two tabs open once", () => {
    const names = otherViewers(
      [
        { id: ASHLEY, name: "Ashley Schmidt" },
        { id: ASHLEY, name: "Ashley Schmidt" },
      ],
      ME,
    );
    expect(names).toEqual(["Ashley Schmidt"]);
  });

  it("reads the presence state of the channel and skips malformed entries", () => {
    const state = {
      [ASHLEY]: [
        { id: ASHLEY, name: "Ashley Schmidt", presence_ref: "a" },
        { id: ASHLEY, name: "Ashley Schmidt", presence_ref: "b" },
      ],
      [ME]: [{ id: ME, name: "Me", presence_ref: "c" }],
      junk: [{ presence_ref: "d" }, { id: 5, name: "x" }],
      blank: [{ id: CLYDE, name: "  ", presence_ref: "e" }],
    };
    const entries = presenceEntries(state);
    expect(otherViewers(entries, ME)).toEqual(["Ashley Schmidt", "Someone"]);
  });
});

describe("saved by someone else while you have it open", () => {
  const baseline = { updatedAt: "2026-12-03T23:00:00.000+00:00", eventAt: "2026-12-03T22:59:00.000+00:00" };
  const unchanged: ChangeState = {
    updatedAt: baseline.updatedAt,
    lastEvent: { at: baseline.eventAt, actorId: ASHLEY, actorName: "Ashley Schmidt" },
    lastOtherEvent: { at: baseline.eventAt, actorId: ASHLEY, actorName: "Ashley Schmidt" },
  };

  it("takes the latest event time and the order's updated_at as the baseline", () => {
    expect(
      changeBaseline("2026-12-03T23:00:00+00:00", [
        { at: "2026-12-03T20:00:00+00:00" },
        { at: "2026-12-03T22:00:00.5+00:00" },
        { at: "2026-12-03T21:00:00+00:00" },
      ]),
    ).toEqual({ updatedAt: "2026-12-03T23:00:00+00:00", eventAt: "2026-12-03T22:00:00.5+00:00" });
    expect(changeBaseline("2026-12-03T23:00:00+00:00", [])).toEqual({
      updatedAt: "2026-12-03T23:00:00+00:00",
      eventAt: null,
    });
  });

  it("warns when someone else saved after you opened it", () => {
    const sarah = { at: "2026-12-03T23:42:10.123456+00:00", actorId: SARAH, actorName: "Sarah Duty" };
    const warning = changeWarning(baseline, { updatedAt: sarah.at, lastEvent: sarah, lastOtherEvent: sarah }, ME);
    expect(warning).toEqual({ kind: "event", name: "Sarah Duty", at: sarah.at });
    // 23:42 UTC is 3:42 PM in California.
    expect(changeWarningText(warning!)).toBe("Sarah Duty saved a change at 3:42 PM. Refresh before you change anything.");
  });

  it("does not warn about your own save", () => {
    const mine = { at: "2026-12-03T23:42:00+00:00", actorId: ME, actorName: "Me" };
    expect(
      changeWarning(baseline, { updatedAt: mine.at, lastEvent: mine, lastOtherEvent: unchanged.lastOtherEvent }, ME),
    ).toBeNull();
  });

  it("does not warn when nothing changed", () => {
    expect(changeWarning(baseline, unchanged, ME)).toBeNull();
  });

  it("does not warn about changes from before you opened it", () => {
    const old = { at: "2026-12-03T20:00:00+00:00", actorId: SARAH, actorName: "Sarah Duty" };
    expect(changeWarning(baseline, { updatedAt: baseline.updatedAt, lastEvent: old, lastOtherEvent: old }, ME)).toBeNull();
  });

  it("still warns about someone else's save when you saved after them", () => {
    const sarah = { at: "2026-12-03T23:30:00+00:00", actorId: SARAH, actorName: "Sarah Duty" };
    const mine = { at: "2026-12-03T23:40:00+00:00", actorId: ME, actorName: "Me" };
    expect(changeWarning(baseline, { updatedAt: mine.at, lastEvent: mine, lastOtherEvent: sarah }, ME)).toEqual({
      kind: "event",
      name: "Sarah Duty",
      at: sarah.at,
    });
  });

  it("says the order changed when it changed without a History line", () => {
    const warning = changeWarning(baseline, { ...unchanged, updatedAt: "2026-12-03T23:10:00+00:00" }, ME);
    expect(warning).toEqual({ kind: "changed" });
    expect(changeWarningText(warning!)).toBe(
      "This work order changed after you opened it. Refresh before you change anything.",
    );
  });

  it("treats an order change that came with your own save as yours", () => {
    const mine = { at: "2026-12-03T23:10:00+00:00", actorId: ME, actorName: "Me" };
    expect(
      changeWarning(baseline, { updatedAt: mine.at, lastEvent: mine, lastOtherEvent: unchanged.lastOtherEvent }, ME),
    ).toBeNull();
  });

  it("says an automatic change happened when no person made it", () => {
    const auto = { at: "2026-12-03T23:05:00+00:00", actorId: null, actorName: null };
    const warning = changeWarning(baseline, { updatedAt: baseline.updatedAt, lastEvent: auto, lastOtherEvent: auto }, ME);
    expect(warning).toEqual({ kind: "event", name: null, at: auto.at });
    expect(changeWarningText(warning!)).toBe(
      "This work order changed automatically at 3:05 PM. Refresh before you change anything.",
    );
  });

  it("warns about any change when the order had no History at load", () => {
    const sarah = { at: "2026-12-03T23:30:00+00:00", actorId: SARAH, actorName: "Sarah Duty" };
    expect(
      changeWarning({ updatedAt: baseline.updatedAt, eventAt: null }, { updatedAt: sarah.at, lastEvent: sarah, lastOtherEvent: sarah }, ME),
    ).toEqual({ kind: "event", name: "Sarah Duty", at: sarah.at });
  });
});

describe("CDS work order page", () => {
  const root = join(fileURLToPath(import.meta.url), "../../..");
  const page = readFileSync(join(root, "src/app/cds/work-orders/[id]/page.tsx"), "utf8");

  it("shows who else has the order open and whether someone saved it", () => {
    expect(page).toContain("<WorkOrderPresence");
    expect(page).toContain("changeBaseline(wo.updated_at, events)");
  });
});
