import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { csvFromRows, dataRoomExportLimit, isDataRoomExport } from "../services/analytics/dataRoom";

describe("admin data room", () => {
  it("exports only the four marts and escapes csv cells", () => {
    expect(isDataRoomExport("card_attention_daily")).toBe(true);
    expect(isDataRoomExport("users")).toBe(false);
    expect(dataRoomExportLimit("nope")).toBe(50_000);
    expect(dataRoomExportLimit(250_000)).toBe(100_000);
    expect(csvFromRows([{ player: "A, B", note: 'say "hi"', empty: null }])).toBe(
      'player,note,empty\n"A, B","say ""hi""",',
    );
    expect(csvFromRows([])).toBe("");
    expect(csvFromRows([{ note: "=cmd()", plus: "+1", minus: "-1", at: "@sum" }])).toBe(
      "note,plus,minus,at\n'=cmd(),'+1,'-1,'@sum",
    );
  });

  it("is admin-only and does not return error.message", () => {
    const route = readFileSync(new URL("../routes/adminDataRoom.ts", import.meta.url), "utf8");
    expect(route).toContain('"/api/admin/analytics/data-room"');
    expect(route).toContain('"/api/admin/analytics/export/:table.csv"');
    expect(route).toContain("isAuthenticated");
    expect(route).toContain("requireAdmin");
    expect(route).not.toMatch(/json\(\{ error: error\.message/);
    expect(route).toContain("Failed to load data room");
    expect(route).toContain("Failed to export data room");
  });
});
