import { describe, expect, it } from "vitest";
import { canEditLineDescription } from "@/components/cds-wo/util";
import { lineDescriptionInput, PASS_THROUGH_DESCRIPTION_MAX } from "@/lib/pass-through";
import { lineDescription } from "@/lib/qbo/invoice";

// Sarah, CDS, 2026-12-10: a labor description per line of labor, printed on the invoice.
describe("description on a labor line", () => {
  it("trims the text, and empty clears it", () => {
    expect(lineDescriptionInput("  Removed and cleaned DPF  ")).toEqual({ ok: true, description: "Removed and cleaned DPF" });
    expect(lineDescriptionInput("")).toEqual({ ok: true, description: null });
    expect(lineDescriptionInput("   ")).toEqual({ ok: true, description: null });
  });

  it("takes up to 500 characters and refuses more", () => {
    expect(PASS_THROUGH_DESCRIPTION_MAX).toBe(500);
    expect(lineDescriptionInput("a".repeat(500))).toEqual({ ok: true, description: "a".repeat(500) });
    expect(lineDescriptionInput("a".repeat(501)).ok).toBe(false);
  });

  it("is editable on service lines until the order is invoiced", () => {
    expect(canEditLineDescription("service", "in_process", false)).toBe(true);
    expect(canEditLineDescription("service", "completed", false)).toBe(true);
    expect(canEditLineDescription("service", "ready_to_invoice", false)).toBe(true);
    expect(canEditLineDescription("service", "pending_review", false)).toBe(true);
  });

  it("is not editable once invoiced (or with a QuickBooks invoice) or cancelled", () => {
    expect(canEditLineDescription("service", "invoiced", false)).toBe(false);
    expect(canEditLineDescription("service", "invoiced", true)).toBe(false);
    expect(canEditLineDescription("service", "completed", true)).toBe(false);
    expect(canEditLineDescription("service", "cancelled", false)).toBe(false);
  });

  it("is only on service lines", () => {
    for (const category of ["part", "kit", "filter", "shipping", "", undefined, null]) {
      expect(canEditLineDescription(category, "in_process", false), String(category)).toBe(false);
    }
  });

  it("prints on the invoice line after the item name", () => {
    expect(lineDescription({ name: "Labor Charge", description: "Removed and cleaned DPF" })).toBe("Labor Charge - Removed and cleaned DPF");
    expect(lineDescription({ name: "Labor Charge", description: null })).toBe("Labor Charge");
  });
});
