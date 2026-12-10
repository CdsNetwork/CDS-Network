import { describe, expect, it } from "vitest";
import { canEditLineDescription, LABOR_SKU } from "@/components/cds-wo/util";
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

  it("is editable on labor lines until the order is invoiced", () => {
    expect(canEditLineDescription("SVC-LABOR", "in_process", false)).toBe(true);
    expect(canEditLineDescription("SVC-LABOR", "completed", false)).toBe(true);
    expect(canEditLineDescription("SVC-LABOR", "ready_to_invoice", false)).toBe(true);
    expect(canEditLineDescription("SVC-LABOR", "pending_review", false)).toBe(true);
  });

  it("is not editable once invoiced (or with a QuickBooks invoice) or cancelled", () => {
    expect(canEditLineDescription("SVC-LABOR", "invoiced", false)).toBe(false);
    expect(canEditLineDescription("SVC-LABOR", "invoiced", true)).toBe(false);
    expect(canEditLineDescription("SVC-LABOR", "completed", true)).toBe(false);
    expect(canEditLineDescription("SVC-LABOR", "cancelled", false)).toBe(false);
  });

  // Sarah, CDS, 2026-12-10: only the lines titled labor (catalog SVC-LABOR), not other service lines.
  it("is only on the labor line (SVC-LABOR), not on other service lines or parts", () => {
    expect(LABOR_SKU).toBe("SVC-LABOR");
    expect(canEditLineDescription("SVC-LABOR", "in_process", false)).toBe(true);
    expect(canEditLineDescription(" svc-labor ", "in_process", false)).toBe(true);
    for (const sku of ["SVC-DPF", "SVC-DOC", "service", "P-1234", "", undefined, null]) {
      expect(canEditLineDescription(sku, "in_process", false), String(sku)).toBe(false);
    }
  });

  it("prints on the invoice line after the item name", () => {
    expect(lineDescription({ name: "Labor Charge", description: "Removed and cleaned DPF" })).toBe("Labor Charge - Removed and cleaned DPF");
    expect(lineDescription({ name: "Labor Charge", description: null })).toBe("Labor Charge");
  });
});
