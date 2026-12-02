import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { EVENT_SELECT, historyActor } from "@/lib/history";

// Who made each change in the work order History (Sarah, CDS, 2026-12-02).
describe("historyActor", () => {
  it("shows the name of the person who made the change", () => {
    expect(historyActor({ full_name: "Sarah Duty" })).toBe("Sarah Duty");
    expect(historyActor({ full_name: "  Joe Shop  " })).toBe("Joe Shop");
  });

  it("says automatic when the portal made the change (no person)", () => {
    expect(historyActor(null)).toBe("automatic");
    expect(historyActor(undefined)).toBe("automatic");
    expect(historyActor({ full_name: null })).toBe("automatic");
    expect(historyActor({ full_name: "  " })).toBe("automatic");
  });

  it("also takes the one-element array shape of an embed", () => {
    expect(historyActor([{ full_name: "Ashley Schmidt" }])).toBe("Ashley Schmidt");
    expect(historyActor([])).toBe("automatic");
  });
});

describe("CDS work order page History", () => {
  const root = join(fileURLToPath(import.meta.url), "../../..");
  const page = readFileSync(join(root, "src/app/cds/work-orders/[id]/page.tsx"), "utf8");

  it("names the profiles foreign key (an unnamed profiles embed is ambiguous, see r69)", () => {
    expect(EVENT_SELECT).toContain("actor:profiles!work_order_events_actor_id_fkey(full_name)");
    expect(page).toContain('from("work_order_events").select(EVENT_SELECT)');
  });

  it("shows the actor next to each History line", () => {
    expect(page).toContain("historyActor(e.actor)");
  });
});
