import type { Express } from "express";
import { isAuthenticated } from "../auth";
import { requireAdmin } from "../auth/requireAdmin";
import {
  dataRoomExportLimit,
  exportMartCsv,
  getDataRoomSummary,
  isDataRoomExport,
} from "../services/analytics/dataRoom";

export function registerAdminDataRoomRoutes(app: Express): void {
  app.get("/api/admin/analytics/data-room", isAuthenticated, requireAdmin, async (_req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    try {
      res.json(await getDataRoomSummary());
    } catch (error) {
      console.error("[DataRoom] summary failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to load data room" });
    }
  });

  app.get("/api/admin/analytics/export/:table.csv", isAuthenticated, requireAdmin, async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    const table = String(req.params.table ?? "");
    if (!isDataRoomExport(table)) {
      res.status(404).json({ error: "Unknown export" });
      return;
    }
    try {
      const csv = await exportMartCsv(table, dataRoomExportLimit(req.query.limit));
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader("Content-Disposition", `attachment; filename="${table}.csv"`);
      res.send(csv);
    } catch (error) {
      console.error("[DataRoom] export failed", error instanceof Error ? error.message : error);
      res.status(500).json({ error: "Failed to export data room" });
    }
  });
}
