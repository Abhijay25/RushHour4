import type { FastifyInstance } from "fastify";
import type { Diagnosis } from "../shared/types";
import { checkKey, checkPath, type StoredCheck } from "./checks";
import type { Storage } from "./storage";
import type { BBox } from "../sim/changes";

/** A diagnosed upload with a location, as planners see it. */
export type Report = { uploadId: string; label: string; lat: number; lng: number; summary: string; createdAt: string };

/** One small object per check that has a report, so finding reports lists only this prefix. key names the check it explains. */
export type StoredReport = Report & { key: string };

export type Box = BBox;

const REPORTS_PREFIX = "reports/";
/** Keyed by check, so a late write for an older check never replaces the newer check's report. */
export const reportPath = (id: string, key: string) => `${REPORTS_PREFIX}${id}/${key}.json`;
const MAX_REPORTS = 200;

export const inBox = (r: { lat: number; lng: number }, [west, south, east, north]: Box) =>
  r.lng >= west && r.lng <= east && r.lat >= south && r.lat <= north;

/** "west,south,east,north" -> Box, or null if it isn't four numbers in order. */
export function parseBbox(raw: unknown): Box | null {
  if (typeof raw !== "string") return null;
  const parts = raw.split(",");
  if (parts.length !== 4 || parts.some((p) => p.trim() === "")) return null;
  const [west, south, east, north] = parts.map(Number);
  if (![west, south, east, north].every(Number.isFinite)) return null;
  if (west < -180 || east > 180 || south < -90 || north > 90 || west >= east || south >= north) return null;
  return [west, south, east, north];
}

/** Saves the report for this check, if the check has a location and is still the upload's latest. */
export async function saveReport(
  storage: Storage,
  id: string,
  key: string,
  check: StoredCheck,
  diagnosis: Diagnosis,
  now: Date = new Date(),
): Promise<void> {
  if (typeof check.lat !== "number" || typeof check.lng !== "number") return;
  const current = await storage.readJson<StoredCheck>(checkPath(id));
  if (!current || checkKey(current) !== key) return;
  if (await storage.exists(reportPath(id, key))) return;
  const report: StoredReport = {
    uploadId: id,
    label: check.place ?? "",
    lat: check.lat,
    lng: check.lng,
    summary: diagnosis.summary,
    createdAt: now.toISOString(),
    key,
  };
  await storage.writeJson(reportPath(id, key), report);
}

/** Reports inside the box whose check is still the upload's latest, newest first, with the key of that check. */
export async function findReportEntries(storage: Storage, box: Box, limit = MAX_REPORTS): Promise<StoredReport[]> {
  const paths = await storage.list(REPORTS_PREFIX);
  const stored = await Promise.all(paths.filter((p) => p.endsWith(".json")).map((p) => storage.readJson<StoredReport>(p)));
  const candidates = stored.filter((r): r is StoredReport => !!r && typeof r.lat === "number" && typeof r.lng === "number" && inBox(r, box));
  // A check redone after the report was saved (new trim or place) makes the report stale until it is diagnosed again.
  const current = await Promise.all(
    candidates.map(async (r) => {
      const check = await storage.readJson<StoredCheck>(checkPath(r.uploadId));
      return check && checkKey(check) === r.key ? r : null;
    }),
  );
  return current
    .filter((r): r is StoredReport => r !== null)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, limit);
}

/** About 100 m, so the public list doesn't give away exactly where a commuter stood. */
const roundCoord = (n: number) => Math.round(n * 1000) / 1000;

/** What planners see: the box test uses exact coordinates, the answer gives them rounded. */
export async function findReports(storage: Storage, box: Box, limit = MAX_REPORTS): Promise<Report[]> {
  return (await findReportEntries(storage, box, limit)).map(({ key: _key, ...report }) => ({
    ...report,
    lat: roundCoord(report.lat),
    lng: roundCoord(report.lng),
  }));
}

export function registerReports(app: FastifyInstance, storage: Storage) {
  app.get<{ Querystring: { bbox?: unknown } }>("/api/reports", async (req, reply) => {
    const box = parseBbox(req.query.bbox);
    if (!box) return reply.code(400).send({ message: "bbox must be west,south,east,north as numbers." });
    try {
      return { reports: await findReports(storage, box) };
    } catch (err) {
      req.log.error({ errName: err instanceof Error ? err.name : typeof err }, "listing reports failed");
      return reply.code(502).send({ message: "Something went wrong on our side.", retryable: true });
    }
  });
}
