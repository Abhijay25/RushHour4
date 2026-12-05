import type { AssignResult } from "./assign";
import { freeTimeSec, isUTurn, turnKey } from "./network";
import type { Demand, Link, LinkId, Network, NodeId, RoadNode } from "./network";
import { bearingDeg, distanceM } from "./osm";

export const JAM_DENSITY_PER_LANE_KM = 150;
/**
 * Typical evening-peak flow as a share of mid-block capacity, by road type. Expressways run near capacity.
 * Arterials are held back by their traffic lights, which give a road about half the green, so they carry
 * about a third of mid-block capacity. A residential street carries a few hundred cars an hour. Off peak
 * is half of this.
 */
const PEAK_SHARE: Record<string, number> = {
  motorway: 0.7, trunk: 0.6, primary: 0.33, secondary: 0.25, tertiary: 0.2, unclassified: 0.15, residential: 0.15,
};
const DEFAULT_PEAK_SHARE = 0.4;
const OFF_PEAK_FACTOR = 0.5;
/**
 * Share of an entry's traffic that carries on along the same road (same name) when it can, by road type.
 * Most expressway traffic passes through a small box; the rest spreads over exits by their capacity.
 */
const THROUGH_SHARE: Record<string, number> = { motorway: 0.85, trunk: 0.7, primary: 0.5, secondary: 0.4, tertiary: 0.3 };
const ALLOCATION_ROUNDS = 50;
const baseType = (l: Link) => l.roadType?.replace(/_link$/, "") ?? "";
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
  if (speedKmh === undefined) {
    const peak = PEAK_SHARE[baseType(link)] ?? DEFAULT_PEAK_SHARE;
    return capacity * peak * (isPeak(hour) ? 1 : OFF_PEAK_FACTOR);
  }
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

const typicalShare = (l: Link) => PEAK_SHARE[baseType(l)] ?? DEFAULT_PEAK_SHARE;

/**
 * Trips per hour from each entry to each exit, before calibration.
 *
 * Each exit has a budget: what its road typically carries. Part of each entry's traffic carries on along
 * the same road (the through share); the rest goes to the exits it can reach, in proportion to the budget
 * they have left. Typical (unobserved) trips never take an exit past its budget, so an entry whose exits
 * are full makes fewer trips; a flow from an observed speed is always sent in full.
 */
export function estimateDemand(net: Network, opts: { speedsKmh?: Record<LinkId, number>; hour: number }): Demand {
  const nodes = new Map(net.nodes.map((n) => [n.id, n]));
  const outOf = (id: NodeId) => net.links.filter((l) => l.from === id);
  const into = (id: NodeId) => net.links.filter((l) => l.to === id);
  const exits = net.exits.map((id) => ({ node: nodes.get(id)!, links: into(id) })).filter((x) => x.node);
  const typical = new Map(exits.map((x) => [x.node.id, x.links.reduce((s, l) => s + laneCapacity(l) * typicalShare(l), 0)]));

  type Row = { id: NodeId; flow: number; observed: boolean; targets: NodeId[]; through: Map<NodeId, number>; rest: number };
  const rows: Row[] = [];
  for (const id of net.entries) {
    const entry = nodes.get(id);
    if (!entry) continue;
    const links = outOf(id);
    const flow = links.reduce((s, l) => s + entryFlowVph(l, opts.hour, opts.speedsKmh?.[l.id]), 0);
    const reached = reachableNodes(net, id);
    const targets = exits.filter((x) => reached.has(x.node.id) && !sameRoad(net, entry, x.node, links, x.links));
    if (flow <= 0 || targets.length === 0) continue;
    const names = new Set(links.map((l) => l.name).filter(Boolean));
    const through = targets.filter((x) => x.links.some((l) => l.name && names.has(l.name)));
    const throughWeight = through.reduce((s, x) => s + typical.get(x.node.id)!, 0);
    const share = throughWeight > 0 ? Math.max(0, ...links.map((l) => THROUGH_SHARE[baseType(l)] ?? 0)) : 0;
    rows.push({
      id,
      flow,
      observed: links.some((l) => opts.speedsKmh?.[l.id] !== undefined),
      targets: targets.map((x) => x.node.id),
      through: new Map(through.map((x) => [x.node.id, (flow * share * typical.get(x.node.id)!) / throughWeight])),
      rest: flow * (1 - share),
    });
  }

  // Through traffic first. Observed through traffic is taken as it is; typical through traffic shares what
  // is left of each exit's budget, and what does not fit joins the entry's other trips.
  const left = new Map(typical);
  for (const r of rows.filter((r) => r.observed)) {
    for (const [to, v] of r.through) left.set(to, left.get(to)! - v);
  }
  const typicalRows = rows.filter((r) => !r.observed);
  const asked = new Map<NodeId, number>();
  for (const r of typicalRows) for (const [to, v] of r.through) asked.set(to, (asked.get(to) ?? 0) + v);
  for (const r of typicalRows) {
    for (const [to, v] of r.through) {
      if (!(v > 0)) continue;
      const fit = Math.min(1, Math.max(0, left.get(to)!) / asked.get(to)!);
      r.through.set(to, v * fit);
      r.rest += v * (1 - fit);
    }
  }
  for (const r of typicalRows) for (const [to, v] of r.through) left.set(to, left.get(to)! - v);
  const room = new Map([...left].map(([to, v]) => [to, Math.max(0, v)]));

  const trips = new Map<NodeId, Map<NodeId, Demand[number]>>();
  const add = (from: NodeId, to: NodeId, vph: number) => {
    if (!(vph > 0)) return;
    const byExit = trips.get(from) ?? new Map<NodeId, Demand[number]>();
    trips.set(from, byExit);
    const row = byExit.get(to) ?? { from, to, vph: 0 };
    row.vph += vph;
    byExit.set(to, row);
  };
  for (const r of rows) for (const [to, v] of r.through) add(r.id, to, v);

  // Observed trips first, all entries together against the room left; what no exit has room for is still
  // sent, by typical exit flow. Then typical trips share the room still left, and are not made without it.
  const observedRows = rows.filter((r) => r.observed && r.rest > 0);
  const unplaced = allocate(observedRows, room, add);
  for (const r of observedRows) {
    const rest = unplaced.get(r.id)!;
    if (!(rest > 0)) continue;
    const sum = r.targets.reduce((s, to) => s + typical.get(to)!, 0);
    for (const to of r.targets) add(r.id, to, sum > 0 ? (rest * typical.get(to)!) / sum : rest / r.targets.length);
  }
  allocate(typicalRows.filter((r) => r.rest > 0), room, add);
  return [...trips.values()].flatMap((byExit) => [...byExit.values()]);
}

/**
 * Send each entry's trips to the exits it can reach without taking any exit past its room. First by room,
 * all entries at once: each round every entry offers what it has left to its exits by their room, and an
 * exit offered more than its room takes its room pro rata. Then, while an entry still has trips, they move
 * along a chain (this entry to an exit, another entry's trips at that exit to one of its other exits, ...)
 * to an exit with room, so every trip that can fit does. Lowers room; returns what each entry could not send.
 */
function allocate(
  given: { id: NodeId; rest: number; targets: NodeId[] }[],
  room: Map<NodeId, number>,
  add: (from: NodeId, to: NodeId, vph: number) => void,
): Map<NodeId, number> {
  const EPS = 1e-9;
  // A fixed order, so the result does not depend on the order entries and exits are listed in.
  const byName = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
  const rows = given.map((r) => ({ ...r, targets: [...r.targets].sort(byName) })).sort((a, b) => byName(a.id, b.id));
  const remaining = new Map(rows.map((r) => [r.id, r.rest]));
  const sent = new Map<NodeId, Map<NodeId, number>>(rows.map((r) => [r.id, new Map()]));
  const sentAt = (from: NodeId, to: NodeId) => sent.get(from)!.get(to) ?? 0;
  const move = (from: NodeId, to: NodeId, v: number) => sent.get(from)!.set(to, sentAt(from, to) + v);

  for (let round = 0; round < ALLOCATION_ROUNDS; round++) {
    const offers = rows.map((r) => {
      const w = r.targets.map((to) => room.get(to)!);
      const sum = w.reduce((s, v) => s + v, 0);
      return w.map((v) => (sum > 0 ? (remaining.get(r.id)! * v) / sum : 0));
    });
    const offered = new Map<NodeId, number>();
    rows.forEach((r, i) => r.targets.forEach((to, j) => offered.set(to, (offered.get(to) ?? 0) + offers[i][j])));
    const accept = new Map([...offered].map(([to, o]) => [to, o > 0 ? Math.min(1, room.get(to)! / o) : 0]));
    let moved = 0;
    rows.forEach((r, i) => r.targets.forEach((to, j) => {
      const v = offers[i][j] * accept.get(to)!;
      if (!(v > 0)) return;
      move(r.id, to, v);
      remaining.set(r.id, remaining.get(r.id)! - v);
      room.set(to, Math.max(0, room.get(to)! - v));
      moved += v;
    }));
    if (moved < EPS) break;
  }

  // Augmenting chains: entry -> exit -> (an entry already sending there) -> another exit ... -> exit with room.
  const byId = new Map(rows.map((r) => [r.id, r]));
  for (const start of rows) {
    while (remaining.get(start.id)! > EPS) {
      // exitReachedBy: the entry whose trips would move to this exit. rowReleases: the exit an entry would
      // move its trips away from.
      const exitReachedBy = new Map<NodeId, NodeId>();
      const rowReleases = new Map<NodeId, NodeId>();
      const seenRows = new Set([start.id]);
      const queue: NodeId[] = [start.id];
      let end: NodeId | null = null;
      while (queue.length && end === null) {
        const row = queue.shift()!;
        for (const to of byId.get(row)!.targets) {
          if (exitReachedBy.has(to)) continue;
          exitReachedBy.set(to, row);
          if (room.get(to)! > EPS) {
            end = to;
            break;
          }
          for (const other of rows) {
            if (seenRows.has(other.id) || !(sentAt(other.id, to) > EPS)) continue;
            seenRows.add(other.id);
            rowReleases.set(other.id, to);
            queue.push(other.id);
          }
        }
      }
      if (end === null) break;
      // Walk back to find the chain and its bottleneck.
      const chain: { row: NodeId; to: NodeId; release: NodeId | null }[] = [];
      let exit: NodeId = end;
      for (;;) {
        const row = exitReachedBy.get(exit)!;
        const release = row === start.id ? null : rowReleases.get(row)!;
        chain.push({ row, to: exit, release });
        if (release === null) break;
        exit = release;
      }
      let amount = Math.min(remaining.get(start.id)!, room.get(end)!);
      for (const c of chain) if (c.release !== null) amount = Math.min(amount, sentAt(c.row, c.release));
      if (!(amount > EPS)) break;
      for (const c of chain) {
        move(c.row, c.to, amount);
        if (c.release !== null) move(c.row, c.release, -amount);
      }
      remaining.set(start.id, remaining.get(start.id)! - amount);
      room.set(end, room.get(end)! - amount);
    }
  }

  for (const [from, byExit] of sent) for (const [to, v] of byExit) add(from, to, v);
  return remaining;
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
