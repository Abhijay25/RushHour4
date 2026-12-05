import { segmentsFromLtaRoads } from "./ltaRoads";
import { createHash, randomUUID } from "node:crypto";
import type { FastifyInstance } from "fastify";
import type { AssignResult, assign } from "../sim/assign";
import type { applyChange, BBox, Change, validateChange } from "../sim/changes";
import type { Demand, Link, LinkId, Network, NodeId } from "../sim/network";
import type { rank, Score, score } from "../sim/scores";
import { linkDisplayName } from "../sim/osm";
import type { selectLink } from "../sim/whereItGoes";
import type { Storage } from "./storage";
import type { Diagnosis, TurnCount } from "../shared/types";
import { checkKey, checkPath, diagnosisPath, type StoredCheck } from "./checks";
import { findReportEntries } from "./reports";
import type { BoxSummary, Dropped, RawChange, RawSuggestion, Suggester } from "./suggest";

export type SpeedSegment = { lat1: number; lng1: number; lat2: number; lng2: number; speedKmh: number };
/** Observed speed per link, km/h. */
export type LinkSpeeds = Record<LinkId, number>;

/** turnCounts come from the upload's diagnosis, when it has one for its latest check. */
export type UploadFinding = { uploadId: string; check: UploadCheck; note: string; place: string; turnCounts?: TurnCount[] };
type UploadCheck = { ok: boolean; junctionType: string; problems: string[] };

export type BoxDeps = {
  suggester: Suggester;
  loadBoxNetwork(bbox: BBox): Promise<Network>;
  speedsFromSegments(net: Network, segments: SpeedSegment[]): LinkSpeeds;
  estimateDemand(net: Network, opts: { hour: number; speeds: LinkSpeeds | null; uploads: UploadFinding[] }): Demand | Promise<Demand>;
  calibrate(net: Network, demand: Demand, speeds: LinkSpeeds | null): { demand: Demand; matchPct: number } | Promise<{ demand: Demand; matchPct: number }>;
  assign: typeof assign;
  validateChange: typeof validateChange;
  applyChange: typeof applyChange;
  score: typeof score;
  rank: typeof rank;
  selectLink: typeof selectLink;
  now?(): Date;
};

type Jam = { linkId: LinkId; name: string | null; vc: number; goesTo: { to: NodeId; share: number }[] };
type Roads = { type: "FeatureCollection"; features: object[] };
type SuggestedChange = { id: string; title: string; why: string; change: Change };
type TestResult = { score: Score; roads: Roads; newHotspots: LinkId[] };

type BoxRecord = {
  id: string;
  bbox: BBox;
  hour: number;
  createdAt: string;
  net: Network;
  demand: Demand;
  baseline: AssignResult;
  calibration: { matchPct: number; usedLtaSpeeds: boolean };
  jams: Jam[];
  uploads: UploadFinding[];
};

const MAX_BOX_M = 2000;
const JAM_VC = 0.9;
const JAMS_TRACED = 5;
const MAX_REFINE_ROUNDS = 2;
const MAX_REFINED_PER_ROUND = 2;
const MAX_UPLOADS = 10;
const MAX_SEGMENTS = 5000;
const MAX_NOTES = 20;
const MAX_NOTE_CHARS = 500;
const SUMMARY_MAX_LINKS = 80;
const ID = /^[0-9a-f-]{36}$/;
const M_PER_DEG_LAT = 110_574;
const M_PER_DEG_LNG_AT_EQUATOR = 111_320;

const boxPath = (id: string) => `boxes/${id}.json`;
const suggestionPath = (id: string, setId: string) => `boxes/${id}/suggestions/${setId}.json`;
const latestSuggestionPath = (id: string) => `boxes/${id}/suggestion.json`;
const testPath = (id: string, key: string) => `boxes/${id}/tests/${key}.json`;

const round = (n: number, places: number) => Math.round(n * 10 ** places) / 10 ** places;
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/** The box's size check; returns the reason it is unusable, or null. */
export function bboxProblem(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length !== 4 || !raw.every(isNum)) {
    return "bbox must be [minLng, minLat, maxLng, maxLat] as numbers.";
  }
  const [minLng, minLat, maxLng, maxLat] = raw;
  if (minLng < -180 || maxLng > 180 || minLat < -90 || maxLat > 90) return "bbox is outside the map.";
  if (minLng >= maxLng || minLat >= maxLat) return "bbox min must be below max.";
  const widthM = (maxLng - minLng) * M_PER_DEG_LNG_AT_EQUATOR * Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const heightM = (maxLat - minLat) * M_PER_DEG_LAT;
  if (widthM > MAX_BOX_M || heightM > MAX_BOX_M) return "The box can be at most 2 km x 2 km.";
  return null;
}

function speedSegmentsProblem(raw: unknown): string | null {
  if (!Array.isArray(raw) || raw.length > MAX_SEGMENTS) return `speedSegments must be a list of at most ${MAX_SEGMENTS}.`;
  const fields = ["lat1", "lng1", "lat2", "lng2", "speedKmh"] as const;
  const ok = raw.every((s) => typeof s === "object" && s !== null && fields.every((f) => isNum((s as Record<string, unknown>)[f])));
  return ok ? null : "Each speed segment needs lat1, lng1, lat2, lng2 and speedKmh as numbers.";
}

const singaporeHour = (d: Date) => (d.getUTCHours() + 8) % 24;

const linkVc = (link: Link, result: AssignResult) => result.linkVc[link.id] ?? 0;

function toRoads(net: Network, result: AssignResult): Roads {
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const features = net.links.map((link) => {
    const a = nodes.get(link.from);
    const b = nodes.get(link.to);
    const coordinates = link.geometry ?? (a && b ? [[a.lng, a.lat], [b.lng, b.lat]] : []);
    const timeSec = result.linkTimesSec[link.id];
    const speedKmh = timeSec > 0 ? round((link.lengthM / timeSec) * 3.6, 1) : link.freeSpeedKmh;
    return {
      type: "Feature",
      geometry: { type: "LineString", coordinates },
      properties: { linkId: link.id, name: linkDisplayName(link), vc: round(linkVc(link, result), 2), speedKmh, lanes: link.lanes },
    };
  });
  return { type: "FeatureCollection", features };
}

/**
 * The worst jams with where their traffic goes. A road split into several links shows once (same name, same
 * fullness), and a link no trip pair uses is left out, so every jam listed has somewhere its traffic goes.
 */
function findJams(deps: BoxDeps, net: Network, demand: Demand, result: AssignResult): Jam[] {
  const jammed = net.links
    .map((link) => ({ link, vc: round(linkVc(link, result), 2) }))
    .filter((j) => j.vc >= JAM_VC)
    .sort((a, b) => b.vc - a.vc);
  const seen = new Set<string>();
  const jams: Jam[] = [];
  for (const { link, vc } of jammed) {
    if (jams.length >= JAMS_TRACED) break;
    const name = linkDisplayName(link);
    const key = `${name}|${vc}`;
    if (name !== null && seen.has(key)) continue;
    seen.add(key);
    const goesTo = new Map<NodeId, number>();
    for (const od of deps.selectLink(net, demand, result, link.id)) goesTo.set(od.to, (goesTo.get(od.to) ?? 0) + od.share);
    if (goesTo.size === 0) continue;
    jams.push({
      linkId: link.id,
      name,
      vc,
      goesTo: [...goesTo].map(([to, share]) => ({ to, share: round(share, 2) })).sort((a, b) => b.share - a.share),
    });
  }
  return jams;
}

/** What Gemini sees: the jams, and the nodes and links within one junction of them. */
function summarise(box: BoxRecord, residentNotes: string[]): BoxSummary {
  const { net, baseline } = box;
  const near = new Set<NodeId>();
  const seedLinks = box.jams.length
    ? box.jams.map((j) => j.linkId)
    : [...net.links].sort((a, b) => linkVc(b, baseline) - linkVc(a, baseline)).slice(0, 5).map((l) => l.id);
  for (const id of seedLinks) {
    const l = net.links.find((x) => x.id === id);
    if (l) near.add(l.from).add(l.to);
  }
  const links = net.links.filter((l) => near.has(l.from) || near.has(l.to)).slice(0, SUMMARY_MAX_LINKS);
  const nodeIds = new Set(links.flatMap((l) => [l.from, l.to]));
  return {
    jams: box.jams,
    nodes: net.nodes.filter((n) => nodeIds.has(n.id)).map((n) => ({ id: n.id, signalised: !!n.signalised })),
    links: links.map((l) => ({ id: l.id, from: l.from, to: l.to, name: l.name ?? null, lanes: l.lanes, vc: round(linkVc(l, baseline), 2) })),
    uploads: box.uploads.map((u) => ({
      junctionType: u.check.junctionType,
      usable: u.check.ok,
      problems: u.check.problems,
      note: u.note,
      place: u.place,
    })),
    residentNotes,
  };
}

/** Same change with keys in any order gives the same key. */
function changeKey(change: unknown): string {
  const sorted = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sorted)
      : typeof v === "object" && v !== null
        ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted((v as Record<string, unknown>)[k])]))
        : v;
  return createHash("sha256").update(JSON.stringify(sorted(change))).digest("hex").slice(0, 32);
}

const failed = { message: "Something went wrong on our side.", retryable: true };

/** Gemini errors can echo resident notes or upload findings, so only the error's kind is logged. */
const safeError = (err: unknown) => ({
  errName: err instanceof Error ? err.name : typeof err,
  status: typeof err === "object" && err !== null && "status" in err ? (err as { status: unknown }).status : undefined,
});

export function registerBoxes(app: FastifyInstance, storage: Storage, deps: BoxDeps) {
  const loadBox = (id: string) => (ID.test(id) ? storage.readJson<BoxRecord>(boxPath(id)) : Promise.resolve(null));

  async function testChange(box: BoxRecord, change: Change): Promise<TestResult> {
    const path = testPath(box.id, changeKey(change));
    const cached = await storage.readJson<TestResult>(path);
    if (cached) return cached;
    const net = deps.applyChange(box.net, change);
    const after = deps.assign(net, box.demand);
    const score = deps.score(box.baseline, after, net);
    const result = { score, roads: toRoads(net, after), newHotspots: score.newHotspots };
    await storage.writeJson(path, result);
    return result;
  }

  app.post<{ Body: { bbox?: unknown; hour?: unknown; uploadIds?: unknown; speedSegments?: unknown; ltaRoads?: unknown } }>("/api/boxes", async (req, reply) => {
    const body = req.body ?? {};
    const problem = bboxProblem(body.bbox);
    if (problem) return reply.code(400).send({ message: problem });
    if (body.hour !== undefined && !(Number.isInteger(body.hour) && (body.hour as number) >= 0 && (body.hour as number) <= 23)) {
      return reply.code(400).send({ message: "hour must be a whole number from 0 to 23." });
    }
    const uploadIds = body.uploadIds;
    if (uploadIds !== undefined && (!Array.isArray(uploadIds) || uploadIds.length > MAX_UPLOADS || !uploadIds.every((u) => typeof u === "string" && ID.test(u)))) {
      return reply.code(400).send({ message: `uploadIds must be a list of at most ${MAX_UPLOADS} upload ids.` });
    }
    const segmentsProblem = body.speedSegments === undefined ? null : speedSegmentsProblem(body.speedSegments);
    if (segmentsProblem) return reply.code(400).send({ message: segmentsProblem });
    // The LTA map can pass its /api/traffic/heatmap features as they are; explicit speedSegments win.
    const fromLta = body.speedSegments === undefined && body.ltaRoads !== undefined ? segmentsFromLtaRoads(body.ltaRoads, MAX_SEGMENTS) : undefined;
    if (typeof fromLta === "string") return reply.code(400).send({ message: fromLta });

    const bbox = body.bbox as BBox;
    const hour = (body.hour as number | undefined) ?? singaporeHour(deps.now?.() ?? new Date());

    let net: Network;
    try {
      net = await deps.loadBoxNetwork(bbox);
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send(failed);
    }

    const segments = (body.speedSegments as SpeedSegment[] | undefined) ?? fromLta;
    const matched = segments?.length ? deps.speedsFromSegments(net, segments) : {};
    const speeds = Object.keys(matched).length ? matched : null;

    const uploads: UploadFinding[] = [];
    try {
      // No uploadIds: use the commuters' reports inside the box, newest first, each pinned to the check it was found by.
      const picked: { uploadId: string; key?: string }[] =
        (uploadIds as string[] | undefined)?.map((uploadId) => ({ uploadId })) ??
        (await findReportEntries(storage, bbox, MAX_UPLOADS)).map((r) => ({ uploadId: r.uploadId, key: r.key }));
      for (const { uploadId, key: foundKey } of picked) {
        const saved = await storage.readJson<StoredCheck & { check: UploadCheck }>(checkPath(uploadId));
        if (!saved) continue;
        const key = checkKey(saved);
        // Rechecked since it was found, possibly at a place outside the box.
        if (foundKey !== undefined && key !== foundKey) continue;
        const diagnosis = await storage.readJson<Diagnosis>(diagnosisPath(uploadId, key));
        uploads.push({
          uploadId,
          check: saved.check,
          note: saved.note ?? "",
          place: saved.place ?? "",
          ...(diagnosis ? { turnCounts: diagnosis.turnCounts } : {}),
        });
      }
    } catch (err) {
      req.log.error(err);
      return reply.code(502).send(failed);
    }

    const estimated = await deps.estimateDemand(net, { hour, speeds, uploads });
    const { demand, matchPct } = await deps.calibrate(net, estimated, speeds);
    const baseline = deps.assign(net, demand);
    const jams = findJams(deps, net, demand, baseline);

    const id = randomUUID();
    const box: BoxRecord = {
      id,
      bbox,
      hour,
      createdAt: new Date().toISOString(),
      net,
      demand,
      baseline,
      calibration: { matchPct, usedLtaSpeeds: speeds !== null },
      jams,
      uploads,
    };
    await storage.writeJson(boxPath(id), box);
    return {
      boxId: id,
      roads: toRoads(net, baseline),
      calibration: box.calibration,
      jams,
      totalVehHours: baseline.totalVehHours,
      uploadIds: uploads.map((u) => u.uploadId),
    };
  });

  app.post<{ Params: { id: string }; Body: { residentNotes?: unknown } }>("/api/boxes/:id/suggest", async (req, reply) => {
    const box = await loadBox(req.params.id);
    if (!box) return reply.code(404).send({ message: "Box not found." });
    const notes = req.body?.residentNotes ?? [];
    if (!Array.isArray(notes) || notes.length > MAX_NOTES || !notes.every((n) => typeof n === "string")) {
      return reply.code(400).send({ message: `residentNotes must be a list of at most ${MAX_NOTES} strings.` });
    }
    const residentNotes = (notes as string[]).map((n) => n.slice(0, MAX_NOTE_CHARS).trim()).filter(Boolean);

    let raw: RawSuggestion;
    try {
      raw = await deps.suggester.suggest(summarise(box, residentNotes));
    } catch (err) {
      req.log.error({ boxId: box.id, ...safeError(err) }, "suggest failed");
      return reply.code(502).send(failed);
    }

    const changes: SuggestedChange[] = [];
    const dropped: Dropped[] = [...raw.dropped];
    for (const c of raw.changes) {
      const v = deps.validateChange(box.net, c.change, box.bbox);
      if (v.ok) changes.push({ id: `c${changes.length + 1}`, title: c.title, why: c.why, change: c.change as Change });
      else dropped.push({ title: c.title, reason: v.reason });
    }
    // Titles and reasons can echo resident notes, so only the count is logged.
    if (dropped.length) req.log.info({ boxId: box.id, dropped: dropped.length }, "dropped suggested changes");

    // Each answer is its own set, so test-all can name the one on screen even after a newer /suggest.
    const suggestionId = randomUUID();
    const suggestion = { suggestionId, diagnosis: raw.diagnosis, changes, notTested: raw.notTested, dropped, residentNotes };
    await storage.writeJson(suggestionPath(box.id, suggestionId), suggestion);
    await storage.writeJson(latestSuggestionPath(box.id), suggestion);
    return { suggestionId, diagnosis: suggestion.diagnosis, changes, notTested: suggestion.notTested, dropped };
  });

  app.post<{ Params: { id: string }; Body: { change?: unknown } }>("/api/boxes/:id/test", async (req, reply) => {
    const box = await loadBox(req.params.id);
    if (!box) return reply.code(404).send({ message: "Box not found." });
    const change = req.body?.change;
    if (change === undefined) return reply.code(400).send({ message: "Missing change." });
    const v = deps.validateChange(box.net, change, box.bbox);
    if (!v.ok) return reply.code(400).send({ message: v.reason });
    return testChange(box, change as Change);
  });

  app.post<{ Params: { id: string }; Body: { refine?: unknown; suggestionId?: unknown } }>("/api/boxes/:id/test-all", async (req, reply) => {
    const box = await loadBox(req.params.id);
    if (!box) return reply.code(404).send({ message: "Box not found." });
    const setId = req.body?.suggestionId;
    if (setId !== undefined && !(typeof setId === "string" && ID.test(setId))) {
      return reply.code(400).send({ message: "suggestionId must be an id from /suggest." });
    }
    type SavedSuggestion = { changes: SuggestedChange[]; residentNotes?: string[] };
    const suggestion = await storage.readJson<SavedSuggestion>(
      setId === undefined ? latestSuggestionPath(box.id) : suggestionPath(box.id, setId as string),
    );
    if (!suggestion) {
      return setId === undefined
        ? reply.code(409).send({ message: "Ask for suggestions first." })
        : reply.code(404).send({ message: "Suggestions not found." });
    }

    type Tested = SuggestedChange & TestResult;
    const tested: Tested[] = [];
    const seen = new Set<string>();
    const ranked = () => deps.rank(tested.map((t) => ({ ...t.score, t }))).map((r) => r.t);
    for (const c of suggestion.changes) {
      seen.add(changeKey(c.change));
      tested.push({ ...c, ...(await testChange(box, c.change)) });
    }

    const dropped: Dropped[] = [];
    let rounds = 0;
    if (req.body?.refine === true) {
      const summary = summarise(box, suggestion.residentNotes ?? []);
      while (rounds < MAX_REFINE_ROUNDS) {
        rounds += 1;
        let proposed: RawChange[];
        try {
          proposed = await deps.suggester.refine(
            summary,
            ranked().map((t) => ({
              id: t.id,
              title: t.title,
              change: t.change,
              totalVehHoursChangePct: t.score.totalVehHoursChangePct,
              newHotspots: t.newHotspots,
              lostTrips: t.score.lostOds.length,
            })),
          );
        } catch (err) {
          req.log.error({ boxId: box.id, ...safeError(err) }, "refine failed");
          break;
        }
        if (!proposed.length) break;
        let k = 0;
        for (const p of proposed.slice(0, MAX_REFINED_PER_ROUND)) {
          k += 1;
          const v = deps.validateChange(box.net, p.change, box.bbox);
          if (!v.ok) {
            dropped.push({ title: p.title, reason: v.reason });
            continue;
          }
          const key = changeKey(p.change);
          if (seen.has(key)) {
            dropped.push({ title: p.title, reason: "Already tested." });
            continue;
          }
          seen.add(key);
          const change = p.change as Change;
          tested.push({ id: `r${rounds}-${k}`, title: p.title, why: p.why, change, ...(await testChange(box, change)) });
        }
      }
    }

    return { results: ranked(), dropped, rounds };
  });
}
