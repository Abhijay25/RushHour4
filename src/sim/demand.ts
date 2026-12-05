import type { AssignResult } from "./assign";
import { freeTimeSec, isUTurn, turnKey } from "./network";
import type { Demand, Link, LinkId, Network, NodeId, RoadNode } from "./network";
import { bearingDeg, distanceM } from "./osm";

export const JAM_DENSITY_PER_LANE_KM = 150;
const PEAK_SHARE = 0.7;
const OFF_PEAK_SHARE = 0.35;
/** Entry and exit closer than this, on the same road, are the two sides of one road at the box edge. */
const SAME_ROAD_M = 60;
const MATCH_RADIUS_M = 30;
const MATCH_BEARING_DEG = 30;
const MATCH_WITHIN = 0.15;
const SCALE_MIN = 0.3;
const SCALE_MAX = 2.0;

export type AssignFn = (net: Network, demand: Demand) => Pick<AssignResult, "linkTimesSec">;
export type TurnCount = { from: LinkId; to: LinkId; vph: number };
export type SpeedSegment = { lat1: number; lng1: number; lat2: number; lng2: number; speedKmh: number };

const laneCapacity = (l: Link) => l.lanes * l.capacityPerLaneVph;
const isPeak = (hour: number) => (hour >= 7 && hour < 9) || (hour >= 17 && hour < 20);

/**
 * Flow on an entry road. From an observed speed by Greenshields: density = jam x (1 - speed / free speed),
 * flow = speed x density. Below half the free speed the road is queueing, so demand is at least capacity.
 * Without a speed, a typical share of capacity for the hour.
 */
function entryFlowVph(link: Link, hour: number, speedKmh: number | undefined): number {
  const capacity = laneCapacity(link);
  if (speedKmh === undefined) return capacity * (isPeak(hour) ? PEAK_SHARE : OFF_PEAK_SHARE);
  const free = link.freeSpeedKmh;
  if (speedKmh < free / 2) return capacity;
  const density = Math.max(0, JAM_DENSITY_PER_LANE_KM * (1 - speedKmh / free));
  return Math.min(capacity, speedKmh * density * link.lanes);
}

function sameRoad(net: Network, entry: RoadNode, exit: RoadNode, entryLinks: Link[], exitLinks: Link[]): boolean {
  if (entry.id === exit.id) return true;
  if (distanceM(entry, exit) > SAME_ROAD_M) return false;
  return entryLinks.some((a) => exitLinks.some((b) =>
    (a.osmWayId !== undefined && a.osmWayId === b.osmWayId) || (a.name !== undefined && a.name === b.name)));
}

/** Trips per hour from each entry to each exit, before calibration. */
export function estimateDemand(net: Network, opts: { speedsKmh?: Record<LinkId, number>; hour: number }): Demand {
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const outOf = (id: NodeId) => net.links.filter((l) => l.from === id);
  const into = (id: NodeId) => net.links.filter((l) => l.to === id);
  const exits = net.exits.map((id) => ({ node: nodes.get(id)!, links: into(id) })).filter((x) => x.node);
  const demand: Demand = [];
  for (const id of net.entries) {
    const entry = nodes.get(id);
    if (!entry) continue;
    const links = outOf(id);
    const flow = links.reduce((s, l) => s + entryFlowVph(l, opts.hour, opts.speedsKmh?.[l.id]), 0);
    const reached = reachableNodes(net, id);
    const targets = exits.filter((x) => reached.has(x.node.id) && !sameRoad(net, entry, x.node, links, x.links));
    const weights = targets.map((x) => x.links.reduce((s, l) => s + laneCapacity(l), 0));
    const sum = weights.reduce((s, w) => s + w, 0);
    if (flow <= 0 || sum <= 0) continue;
    targets.forEach((x, i) => {
      if (weights[i] > 0) demand.push({ from: id, to: x.node.id, vph: (flow * weights[i]) / sum });
    });
  }
  return demand;
}

/** Nodes a driver can reach from a node, with banned turns and U-turns left out. */
function reachableNodes(net: Network, from: NodeId): Set<NodeId> {
  const banned = new Set(net.bannedTurns.map((t) => turnKey(t.from, t.to)));
  const outOf = new Map<NodeId, Link[]>();
  for (const l of net.links) outOf.set(l.from, [...(outOf.get(l.from) ?? []), l]);
  const seen = new Set<LinkId>();
  const stack = [...(outOf.get(from) ?? [])];
  for (const l of stack) seen.add(l.id);
  const reached = new Set<NodeId>();
  while (stack.length) {
    const link = stack.pop()!;
    reached.add(link.to);
    for (const next of outOf.get(link.to) ?? []) {
      if (seen.has(next.id) || isUTurn(link, next) || banned.has(turnKey(link.id, next.id))) continue;
      seen.add(next.id);
      stack.push(next);
    }
  }
  return reached;
}

/** Fastest free-flow route from one node to another as link ids, with banned turns and U-turns left out. */
function freeFlowPath(net: Network, from: NodeId, to: NodeId): LinkId[] | null {
  const banned = new Set(net.bannedTurns.map((t) => turnKey(t.from, t.to)));
  const byId = new Map(net.links.map((l) => [l.id, l]));
  const outOf = new Map<NodeId, Link[]>();
  for (const l of net.links) outOf.set(l.from, [...(outOf.get(l.from) ?? []), l]);
  const best = new Map<LinkId, number>();
  const prev = new Map<LinkId, LinkId | null>();
  const open: { id: LinkId; t: number }[] = [];
  for (const l of outOf.get(from) ?? []) {
    best.set(l.id, freeTimeSec(l));
    prev.set(l.id, null);
    open.push({ id: l.id, t: freeTimeSec(l) });
  }
  while (open.length) {
    open.sort((a, b) => a.t - b.t);
    const { id, t } = open.shift()!;
    if (t > best.get(id)!) continue;
    const link = byId.get(id)!;
    if (link.to === to) {
      const path: LinkId[] = [];
      for (let cur: LinkId | null = id; cur !== null; cur = prev.get(cur) ?? null) path.unshift(cur);
      return path;
    }
    for (const next of outOf.get(link.to) ?? []) {
      if (isUTurn(link, next) || banned.has(turnKey(id, next.id))) continue;
      const nt = t + freeTimeSec(next);
      if (nt < (best.get(next.id) ?? Infinity)) {
        best.set(next.id, nt);
        prev.set(next.id, id);
        open.push({ id: next.id, t: nt });
      }
    }
  }
  return null;
}

/**
 * Replace the estimate around one junction with counted turns (from a video). Trips whose free-flow route
 * makes a counted turn there are scaled so they add up to the count. A counted turn no estimated trip makes
 * is ignored, and trips are not rerouted.
 */
export function applyTurnCounts(demand: Demand, net: Network, nodeId: NodeId, counts: TurnCount[]): Demand {
  const byId = new Map(net.links.map((l) => [l.id, l]));
  const turnOf = demand.map((row) => {
    const path = freeFlowPath(net, row.from, row.to) ?? [];
    for (let i = 0; i < path.length - 1; i++) {
      if (byId.get(path[i])!.to === nodeId) return turnKey(path[i], path[i + 1]);
    }
    return null;
  });
  const factor = new Map<string, number>();
  for (const c of counts) {
    const key = turnKey(c.from, c.to);
    const estimated = demand.reduce((s, r, i) => s + (turnOf[i] === key ? r.vph : 0), 0);
    if (estimated > 0) factor.set(key, c.vph / estimated);
  }
  return demand.map((row, i) => {
    const f = turnOf[i] === null ? undefined : factor.get(turnOf[i]!);
    return f === undefined ? row : { ...row, vph: row.vph * f };
  });
}

/**
 * Scale all demand (0.3 to 2.0) so the model's link speeds best match observed speeds, by squared relative
 * error. matchPct is the share of observed links whose model speed is within 15%.
 */
export function calibrate(
  net: Network, demand: Demand, observedSpeeds: Record<LinkId, number>, assignFn: AssignFn,
): { scale: number; matchPct: number } {
  const byId = new Map(net.links.map((l) => [l.id, l]));
  const observed = Object.entries(observedSpeeds).filter(([id, v]) => byId.has(id) && v > 0);
  if (observed.length === 0) return { scale: 1, matchPct: 0 };

  const modelSpeeds = (scale: number) => {
    const { linkTimesSec } = assignFn(net, demand.map((r) => ({ ...r, vph: r.vph * scale })));
    return observed.map(([id]) => (byId.get(id)!.lengthM / linkTimesSec[id]) * 3.6);
  };
  const error = (scale: number) =>
    modelSpeeds(scale).reduce((s, m, i) => s + ((m - observed[i][1]) / observed[i][1]) ** 2, 0);

  // A coarse scan that includes 1, then golden-section search around the best point. On a tie the scale
  // nearer 1 wins, so a flat fit leaves demand as estimated.
  const step = 0.1;
  const same = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
  let best = 1;
  let bestErr = error(1);
  for (let i = 0; i <= Math.round((SCALE_MAX - SCALE_MIN) / step); i++) {
    const s = Math.round((SCALE_MIN + i * step) * 10) / 10;
    const e = error(s);
    if ((e < bestErr && !same(e, bestErr)) || (same(e, bestErr) && Math.abs(s - 1) < Math.abs(best - 1))) [best, bestErr] = [s, e];
  }
  let lo = Math.max(SCALE_MIN, best - step);
  let hi = Math.min(SCALE_MAX, best + step);
  const g = (Math.sqrt(5) - 1) / 2;
  let x1 = hi - g * (hi - lo);
  let x2 = lo + g * (hi - lo);
  let e1 = error(x1);
  let e2 = error(x2);
  for (let i = 0; i < 25; i++) {
    if (e1 <= e2) {
      hi = x2;
      x2 = x1;
      e2 = e1;
      x1 = hi - g * (hi - lo);
      e1 = error(x1);
    } else {
      lo = x1;
      x1 = x2;
      e1 = e2;
      x2 = lo + g * (hi - lo);
      e2 = error(x2);
    }
  }
  const refined = (lo + hi) / 2;
  const refinedErr = error(refined);
  const scale = refinedErr < bestErr && !same(refinedErr, bestErr) ? refined : best;

  const model = modelSpeeds(scale);
  const matched = model.filter((m, i) => Math.abs(m - observed[i][1]) / observed[i][1] <= MATCH_WITHIN).length;
  return { scale, matchPct: Math.round((matched / observed.length) * 100) };
}

/** Metres east and north of a reference point; good enough within a box a few km across. */
function project(lat: number, lng: number, ref: { lat: number; lng: number }): [number, number] {
  const m = 111_195;
  return [(lng - ref.lng) * m * Math.cos((ref.lat * Math.PI) / 180), (lat - ref.lat) * m];
}

function distanceToSegment(p: [number, number], a: [number, number], b: [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/**
 * Observed speeds per link from road segments with speeds. Each segment goes to the nearest link whose
 * line passes within 30 m of the segment's midpoint and runs within 30 degrees of its bearing; a link with
 * several segments gets their average.
 */
export function speedsFromSegments(net: Network, segments: SpeedSegment[]): Record<LinkId, number> {
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const lines = net.links.map((l) => ({
    id: l.id,
    pts: (l.geometry ?? [[nodes.get(l.from)!.lng, nodes.get(l.from)!.lat], [nodes.get(l.to)!.lng, nodes.get(l.to)!.lat]])
      .map(([lng, lat]) => ({ lat, lng })),
  }));
  const sums = new Map<LinkId, { total: number; n: number }>();
  for (const seg of segments) {
    const mid = { lat: (seg.lat1 + seg.lat2) / 2, lng: (seg.lng1 + seg.lng2) / 2 };
    const bearing = bearingDeg({ lat: seg.lat1, lng: seg.lng1 }, { lat: seg.lat2, lng: seg.lng2 });
    let bestId: LinkId | null = null;
    let bestD = MATCH_RADIUS_M;
    for (const line of lines) {
      for (let i = 0; i < line.pts.length - 1; i++) {
        const a = line.pts[i];
        const b = line.pts[i + 1];
        const diff = Math.abs(((bearingDeg(a, b) - bearing + 540) % 360) - 180);
        if (diff > MATCH_BEARING_DEG) continue;
        const d = distanceToSegment([0, 0], project(a.lat, a.lng, mid), project(b.lat, b.lng, mid));
        if (d <= bestD) [bestId, bestD] = [line.id, d];
      }
    }
    if (bestId === null) continue;
    const s = sums.get(bestId) ?? { total: 0, n: 0 };
    sums.set(bestId, { total: s.total + seg.speedKmh, n: s.n + 1 });
  }
  return Object.fromEntries([...sums].map(([id, s]) => [id, s.total / s.n]));
}
