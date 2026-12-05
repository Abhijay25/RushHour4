import type { BBox } from "./changes";
import { DEFAULT_GREEN_SHARE } from "./network";
import type { Link, Network, NodeId, RoadNode, Turn } from "./network";

type Box = { south: number; west: number; north: number; east: number };

type Tags = Record<string, string>;
export type OverpassElement =
  | { type: "node"; id: number; lat: number; lon: number; tags?: Tags }
  | { type: "way"; id: number; nodes: number[]; tags?: Tags }
  | { type: "relation"; id: number; members: { type: string; ref: number; role: string }[]; tags?: Tags };
export type OverpassJson = { elements: OverpassElement[] };

type RoadType = "motorway" | "trunk" | "primary" | "secondary" | "tertiary" | "unclassified" | "residential";
const ROAD_TYPES: Record<RoadType, { lanes: number; speedKmh: number; capacityPerLaneVph: number }> = {
  motorway: { lanes: 3, speedKmh: 90, capacityPerLaneVph: 2000 },
  trunk: { lanes: 3, speedKmh: 70, capacityPerLaneVph: 2000 },
  primary: { lanes: 2, speedKmh: 60, capacityPerLaneVph: 1800 },
  secondary: { lanes: 2, speedKmh: 50, capacityPerLaneVph: 1800 },
  tertiary: { lanes: 1, speedKmh: 50, capacityPerLaneVph: 1200 },
  unclassified: { lanes: 1, speedKmh: 40, capacityPerLaneVph: 1200 },
  residential: { lanes: 1, speedKmh: 40, capacityPerLaneVph: 1200 },
};
const LINK_ROAD_LANES = 1;
const SIGNAL_RADIUS_M = 30;
/** Less of a segment than this inside the box is a touch on the edge, not a crossing. */
const MIN_INSIDE_M = 0.01;

type Point = { lat: number; lng: number };

export function distanceM(a: Point, b: Point): number {
  const r = 6371008.8;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * r * Math.asin(Math.min(1, Math.sqrt(h)));
}

function roadType(tags: Tags): { type: RoadType; isLinkRoad: boolean } | null {
  const m = /^(motorway|trunk|primary|secondary|tertiary|unclassified|residential)(_link)?$/.exec(tags.highway ?? "");
  if (!m) return null;
  if (tags.access === "private" || tags.access === "no") return null;
  return { type: m[1] as RoadType, isLinkRoad: Boolean(m[2]) };
}

/** "forward", "backward" or "both", from oneway and the roads OSM treats as one-way by default. */
function directions(tags: Tags, type: RoadType): { forward: boolean; backward: boolean } {
  const oneway = tags.oneway;
  if (oneway === "-1" || oneway === "reverse") return { forward: false, backward: true };
  if (oneway === "yes" || oneway === "true" || oneway === "1") return { forward: true, backward: false };
  if (oneway === "no") return { forward: true, backward: true };
  const impliedOneway = type === "motorway" || tags.junction === "roundabout" || tags.junction === "circular";
  return { forward: true, backward: !impliedOneway };
}

const positiveInt = (s: string | undefined) => {
  const n = s === undefined ? NaN : parseInt(s, 10);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

function lanesPerDirection(tags: Tags, type: RoadType, isLinkRoad: boolean, twoWay: boolean) {
  const fallback = isLinkRoad ? LINK_ROAD_LANES : ROAD_TYPES[type].lanes;
  const total = positiveInt(tags.lanes);
  const split = total === undefined ? undefined : twoWay ? Math.max(1, Math.ceil(total / 2)) : total;
  const splitBack = total === undefined ? undefined : twoWay ? Math.max(1, Math.floor(total / 2)) : total;
  return {
    forward: positiveInt(tags["lanes:forward"]) ?? split ?? fallback,
    backward: positiveInt(tags["lanes:backward"]) ?? splitBack ?? fallback,
  };
}

function speedKmh(tags: Tags, type: RoadType): number {
  const m = /^\s*(\d+(?:\.\d+)?)\s*(mph|km\/h|kmh)?\s*$/.exec(tags.maxspeed ?? "");
  if (!m) return ROAD_TYPES[type].speedKmh;
  const v = parseFloat(m[1]);
  return m[2] === "mph" ? v * 1.609344 : v;
}

/** Where segment a-b is inside the box, as fractions [t0, t1] along it, or null when it misses the box. */
function clipSegment(a: Point, b: Point, box: Box): [number, number] | null {
  let t0 = 0;
  let t1 = 1;
  const dx = b.lng - a.lng;
  const dy = b.lat - a.lat;
  const checks: [number, number][] = [
    [-dx, a.lng - box.west], [dx, box.east - a.lng], [-dy, a.lat - box.south], [dy, box.north - a.lat],
  ];
  for (const [p, q] of checks) {
    if (p === 0) {
      if (q < 0) return null;
      continue;
    }
    const r = q / p;
    if (p < 0) t0 = Math.max(t0, r);
    else t1 = Math.min(t1, r);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}

function pointAt(a: Point, b: Point, t: number, box: Box): Point {
  if (t === 0) return a;
  if (t === 1) return b;
  const snap = (v: number, lo: number, hi: number) =>
    Math.abs(v - lo) < 1e-12 ? lo : Math.abs(v - hi) < 1e-12 ? hi : v;
  return {
    lat: snap(a.lat + (b.lat - a.lat) * t, box.south, box.north),
    lng: snap(a.lng + (b.lng - a.lng) * t, box.west, box.east),
  };
}

/** Green in a cycle after the time lost between phases. */
const CYCLE_GREEN = 0.9;
/** Green for the main road's phase, of two, by how many ranks below it the smallest road is (0, 1, 2+). */
const MAIN_GREEN_SHARE = [DEFAULT_GREEN_SHARE, 0.5, 0.6];
const RANKS = ["residential", "unclassified", "tertiary", "secondary", "primary", "trunk", "motorway"];
/** Higher for bigger roads; a slip road ranks with the road it serves. */
const roadRank = (l: Link) => RANKS.indexOf((l.roadType ?? "").replace(/_link$/, ""));

const TYPE_NAMES: Record<string, string> = {
  motorway: "Unnamed expressway", trunk: "Unnamed major road", primary: "Unnamed main road",
  secondary: "Unnamed secondary road", tertiary: "Unnamed minor road", unclassified: "Unnamed minor road",
  residential: "Unnamed residential road",
};

/** The road's name, or a readable one from its type when OSM has none; null when neither is known. */
export function linkDisplayName(link: Link): string | null {
  if (link.name) return link.name;
  if (!link.roadType) return null;
  if (link.roadType.endsWith("_link")) return "Slip road";
  return TYPE_NAMES[link.roadType] ?? null;
}

/** Two approaches can share green when they arrive head on (opposite sides) or side by side. */
function canShareGreen(a: Link, b: Link): boolean {
  const arrive = (l: Link) => {
    const g = l.geometry!;
    return bearingDeg(toPoint(g[g.length - 2]), toPoint(g[g.length - 1]));
  };
  const d = Math.abs(((arrive(a) - arrive(b) + 540) % 360) - 180);
  return d <= SHARE_PHASE_DEG || d >= 180 - SHARE_PHASE_DEG;
}
const SHARE_PHASE_DEG = 30;

/** Compass bearing in degrees from a to b, 0 = north, 90 = east. */
export function bearingDeg(a: Point, b: Point): number {
  const rad = Math.PI / 180;
  const y = Math.sin((b.lng - a.lng) * rad) * Math.cos(b.lat * rad);
  const x = Math.cos(a.lat * rad) * Math.sin(b.lat * rad) - Math.sin(a.lat * rad) * Math.cos(b.lat * rad) * Math.cos((b.lng - a.lng) * rad);
  return (Math.atan2(y, x) / rad + 360) % 360;
}

const toPoint = ([lng, lat]: [number, number]): Point => ({ lat, lng });

/** Turn from the end of one link into the start of the next, -180..180, positive to the right. */
function turnAngle(into: Link, out: Link): number {
  const g1 = into.geometry!;
  const g2 = out.geometry!;
  const d = bearingDeg(toPoint(g2[0]), toPoint(g2[1])) - bearingDeg(toPoint(g1[g1.length - 2]), toPoint(g1[g1.length - 1]));
  return ((d + 540) % 360) - 180;
}

/**
 * A from way that runs through the via node has links into it from both sides; the turn's direction says
 * which one the restriction means. Kinds without a direction (no_entry, no_exit) match every pair.
 */
function turnMatches(kind: string, angle: number): boolean {
  switch (kind) {
    case "right_turn": return angle > 30 && angle < 150;
    case "left_turn": return angle < -30 && angle > -150;
    case "straight_on": return Math.abs(angle) <= 30;
    case "u_turn": return Math.abs(angle) >= 150;
    default: return true;
  }
}

type PathPoint ={ id: NodeId; lat: number; lng: number; osm: boolean; split: boolean };

/**
 * Overpass JSON (roads with their nodes, signal nodes and restriction relations) to a network inside the box.
 * Junctions shared by roads become nodes; roads crossing the box edge are cut there, and the cut points are
 * the entries (traffic coming in) and exits (traffic going out).
 */
export function networkFromOverpass(json: OverpassJson, [west, south, east, north]: BBox): Network {
  const bbox: Box = { west, south, east, north };
  const osmNodes = new Map<number, { lat: number; lng: number; tags?: Tags }>();
  const ways: { id: number; nodes: number[]; tags: Tags; type: RoadType; isLinkRoad: boolean }[] = [];
  const relations: Extract<OverpassElement, { type: "relation" }>[] = [];
  for (const el of json.elements) {
    if (el.type === "node") {
      const prev = osmNodes.get(el.id);
      osmNodes.set(el.id, { lat: el.lat, lng: el.lon, tags: el.tags ?? prev?.tags });
    } else if (el.type === "way") {
      const rt = el.tags && roadType(el.tags);
      if (rt) ways.push({ id: el.id, nodes: el.nodes, tags: el.tags!, ...rt });
    } else if (el.type === "relation") relations.push(el);
  }

  // Consecutive nodes of one road at the same spot are one junction, whichever id other roads use. Nodes
  // that only share coordinates (a bridge over a road) stay apart.
  const canonical = new Map<number, number>();
  const root = (id: number): number => {
    const parent = canonical.get(id);
    return parent === undefined || parent === id ? id : root(parent);
  };
  for (const w of ways) {
    for (let i = 1; i < w.nodes.length; i++) {
      const a = osmNodes.get(w.nodes[i - 1]);
      const b = osmNodes.get(w.nodes[i]);
      if (!a || !b || a.lat !== b.lat || a.lng !== b.lng) continue;
      const [ra, rb] = [root(w.nodes[i - 1]), root(w.nodes[i])];
      if (ra === rb) continue;
      canonical.set(rb, ra);
      if (osmNodes.get(rb)?.tags?.highway === "traffic_signals") osmNodes.get(ra)!.tags = osmNodes.get(rb)!.tags;
    }
  }
  const canon = root;
  for (const w of ways) w.nodes = w.nodes.map(canon).filter((id, i, a) => i === 0 || id !== a[i - 1]);

  const usage = new Map<number, number>();
  for (const w of ways) for (const id of w.nodes) usage.set(id, (usage.get(id) ?? 0) + 1);

  const nodes = new Map<NodeId, RoadNode>();
  const links: Link[] = [];
  const entries = new Set<NodeId>();
  const exits = new Set<NodeId>();
  const signalised = new Set<NodeId>();
  const wayLinks = new Map<number, Link[]>();
  // OSM nodes on the box edge where some road continues outside, by the direction of travel.
  const inFromOutside = new Set<NodeId>();
  const outToOutside = new Set<NodeId>();
  const onEdge = (p: Point) =>
    ((p.lat === bbox.south || p.lat === bbox.north) && p.lng >= bbox.west && p.lng <= bbox.east) ||
    ((p.lng === bbox.west || p.lng === bbox.east) && p.lat >= bbox.south && p.lat <= bbox.north);

  for (const way of ways) {
    const pts = way.nodes.map((id) => ({ id, ...osmNodes.get(id)! })).filter((p) => p.lat !== undefined);
    if (pts.length < 2) continue;

    // Distance along the whole way, to find junctions within reach of a signal on the same way.
    const along: number[] = [0];
    for (let i = 1; i < pts.length; i++) along.push(along[i - 1] + distanceM(pts[i - 1], pts[i]));
    const signalAt = pts.flatMap((p, i) => (p.tags?.highway === "traffic_signals" ? [along[i]] : []));
    const nearSignal = (i: number) => signalAt.some((d) => Math.abs(d - along[i]) <= SIGNAL_RADIUS_M);

    // Cut the way into runs inside the box, then into segments at junctions.
    const runs: { pts: PathPoint[]; startsAtEdge: boolean; endsAtEdge: boolean }[] = [];
    let run: (typeof runs)[number] | null = null;
    const osmPoint = (i: number): PathPoint => {
      const p = pts[i];
      const id = String(p.id);
      const split = (usage.get(p.id) ?? 0) > 1 || i === 0 || i === pts.length - 1;
      if (split && nearSignal(i)) signalised.add(id);
      return { id, lat: p.lat, lng: p.lng, osm: true, split };
    };
    const edgePoint = (i: number, t: number, side: "in" | "out"): PathPoint => {
      const p = pointAt(pts[i], pts[i + 1], t, bbox);
      return { id: `edge:${way.id}:${i}:${side}`, lat: p.lat, lng: p.lng, osm: false, split: true };
    };
    const dirs = directions(way.tags, way.type);
    for (let i = 0; i < pts.length - 1; i++) {
      const segLen = distanceM(pts[i], pts[i + 1]);
      if (segLen === 0) continue;
      const clip = clipSegment(pts[i], pts[i + 1], bbox);
      if (!clip || (clip[1] - clip[0]) * segLen < MIN_INSIDE_M) {
        // Outside, or only touching the edge or a corner.
        if (run) {
          runs.push(run);
          run = null;
        }
        const [a, b] = [String(pts[i].id), String(pts[i + 1].id)];
        if (onEdge(pts[i])) {
          if (dirs.forward) outToOutside.add(a);
          if (dirs.backward) inFromOutside.add(a);
        }
        if (onEdge(pts[i + 1])) {
          if (dirs.forward) inFromOutside.add(b);
          if (dirs.backward) outToOutside.add(b);
        }
        continue;
      }
      const [t0, t1] = clip;
      if (!run) {
        run = t0 > 0
          ? { pts: [edgePoint(i, t0, "in")], startsAtEdge: true, endsAtEdge: false }
          : { pts: [osmPoint(i)], startsAtEdge: false, endsAtEdge: false };
      }
      if (t1 < 1) {
        run.pts.push(edgePoint(i, t1, "out"));
        run.endsAtEdge = true;
        runs.push(run);
        run = null;
      } else {
        run.pts.push(osmPoint(i + 1));
      }
    }
    if (run) runs.push(run);

    type Part = { pts: PathPoint[]; aEdge: boolean; bEdge: boolean };
    let parts: Part[] = [];
    for (const r of runs) {
      const cuts = r.pts.flatMap((p, i) => (i === 0 || i === r.pts.length - 1 || p.split ? [i] : []));
      for (let c = 0; c < cuts.length - 1; c++) {
        parts.push({ pts: r.pts.slice(cuts[c], cuts[c + 1] + 1), aEdge: c === 0 && r.startsAtEdge, bEdge: c === cuts.length - 2 && r.endsAtEdge });
      }
    }
    // A closed way (a roundabout) or a loop back to the same node: split each arc in the middle, so no link
    // starts and ends at one node and two arcs between the same junctions are not mistaken for a U-turn.
    const closed = pts.length > 2 && pts[0].id === pts[pts.length - 1].id;
    let mid = 0;
    parts = parts.flatMap((part) => {
      const { pts: ps } = part;
      if (!closed && ps[0].id !== ps[ps.length - 1].id) return [part];
      let m = Math.floor(ps.length / 2);
      if (ps.length === 2) {
        const a = ps[0];
        const b = ps[1];
        ps.splice(1, 0, { id: `mid:${way.id}:${mid++}`, lat: (a.lat + b.lat) / 2, lng: (a.lng + b.lng) / 2, osm: false, split: true });
        m = 1;
      }
      return [{ pts: ps.slice(0, m + 1), aEdge: part.aEdge, bEdge: false }, { pts: ps.slice(m), aEdge: false, bEdge: part.bEdge }];
    });

    const lanes = lanesPerDirection(way.tags, way.type, way.isLinkRoad, dirs.forward && dirs.backward);
    const freeSpeedKmh = speedKmh(way.tags, way.type);
    const { capacityPerLaneVph } = ROAD_TYPES[way.type];
    const made: Link[] = [];
    let seg = 0;

    for (const { pts: part, aEdge, bEdge } of parts) {
      const a = part[0];
      const b = part[part.length - 1];
      if (a.id === b.id) continue;
      let lengthM = 0;
      for (let i = 1; i < part.length; i++) lengthM += distanceM(part[i - 1], part[i]);
      if (lengthM === 0) continue;
      for (const p of [a, b]) if (!nodes.has(p.id)) nodes.set(p.id, { id: p.id, lat: p.lat, lng: p.lng });
      const geometry = part.map((p) => [p.lng, p.lat] as [number, number]);
      const base = { lengthM, freeSpeedKmh, capacityPerLaneVph, roadType: way.tags.highway, osmWayId: way.id, ...(way.tags.name ? { name: way.tags.name } : {}) };
      if (dirs.forward) {
        made.push({ id: `w${way.id}:${seg}:f`, from: a.id, to: b.id, lanes: lanes.forward, ...base, geometry });
        if (aEdge) entries.add(a.id);
        if (bEdge) exits.add(b.id);
      }
      if (dirs.backward) {
        made.push({ id: `w${way.id}:${seg}:b`, from: b.id, to: a.id, lanes: lanes.backward, ...base, geometry: [...geometry].reverse() });
        if (bEdge) entries.add(b.id);
        if (aEdge) exits.add(a.id);
      }
      seg++;
    }
    wayLinks.set(way.id, made);
    links.push(...made);
  }

  for (const l of links) {
    if (inFromOutside.has(l.from)) entries.add(l.from);
    if (outToOutside.has(l.to)) exits.add(l.to);
  }

  for (const id of signalised) {
    const n = nodes.get(id);
    if (n) n.signalised = true;
  }
  // At lights, approaches that come from opposite sides (or the same side) can share a phase; others need
  // their own. One cycle's green is split over the phases, the main road's phase getting more when smaller
  // roads meet it; roads of one rank share evenly.
  const approaches = new Map<NodeId, Link[]>();
  for (const l of links) if (nodes.get(l.to)?.signalised) approaches.set(l.to, [...(approaches.get(l.to) ?? []), l]);
  for (const into of approaches.values()) {
    const phases: Link[][] = [];
    for (const l of [...into].sort((a, b) => roadRank(b) - roadRank(a))) {
      const phase = phases.find((p) => p.every((o) => canShareGreen(l, o)));
      if (phase) phase.push(l);
      else phases.push([l]);
    }
    if (phases.length < 2) {
      for (const l of into) l.greenShare = DEFAULT_GREEN_SHARE;
      continue;
    }
    const top = roadRank(phases[0][0]);
    const gap = top - Math.min(...into.map(roadRank));
    // Weighted so two phases give the main road MAIN_GREEN_SHARE and the side road the rest of the cycle.
    const main = MAIN_GREEN_SHARE[Math.min(gap, 2)];
    const mainWeight = main / (CYCLE_GREEN - main);
    const unit = CYCLE_GREEN / (mainWeight + phases.length - 1);
    phases.forEach((p, i) => {
      for (const l of p) l.greenShare = i === 0 ? mainWeight * unit : unit;
    });
  }

  const bannedTurns: Turn[] = [];
  for (const rel of relations) {
    if (rel.tags?.type !== "restriction" || !rel.tags.restriction?.startsWith("no_")) continue;
    const from = rel.members.find((m) => m.role === "from" && m.type === "way");
    const via = rel.members.find((m) => m.role === "via" && m.type === "node");
    const to = rel.members.find((m) => m.role === "to" && m.type === "way");
    if (!from || !via || !to) continue;
    const viaId = String(canon(via.ref));
    const ins = (wayLinks.get(from.ref) ?? []).filter((l) => l.to === viaId);
    const outs = (wayLinks.get(to.ref) ?? []).filter((l) => l.from === viaId);
    const kind = rel.tags.restriction.slice(3);
    const pairs = ins.flatMap((i) => outs.filter((o) => o.id !== i.id).map((o) => ({ from: i, to: o })));
    // One candidate pair is the turn meant; several are told apart by the turn's direction.
    const meant = pairs.length === 1 ? pairs : pairs.filter((p) => turnMatches(kind, turnAngle(p.from, p.to)));
    for (const p of meant) bannedTurns.push({ from: p.from.id, to: p.to.id });
  }

  return { nodes: [...nodes.values()], links, bannedTurns, entries: [...entries].sort(), exits: [...exits].sort() };
}
