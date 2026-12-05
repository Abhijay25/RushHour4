import { isUTurn, turnKey } from "./network";
import type { Link, LinkId, Network, NodeId, RoadNode } from "./network";

export type BBox = [west: number, south: number, east: number, north: number];

export type Change =
  | { type: "signal_green_share"; link: LinkId; share: number }
  | { type: "add_lane"; link: LinkId; count?: number }
  | { type: "remove_lane"; link: LinkId; count?: number }
  | { type: "ban_turn"; from: LinkId; to: LinkId }
  | { type: "allow_turn"; from: LinkId; to: LinkId }
  | { type: "split_road"; from: NodeId; to: NodeId; lanes: number }
  | { type: "close_road"; link: LinkId; lanes?: 1 }
  | { type: "reverse_lane_peak"; link: LinkId };

export type Validation = { ok: true } | { ok: false; reason: string };

export const SPLIT_MAX_DISTANCE_M = 600;
export const SPLIT_DETOUR_FACTOR = 1.3;
export const SPLIT_SPEED_KMH = 50;
export const SPLIT_CAPACITY_PER_LANE_VPH = 1800;

const CHANGE_TYPES = [
  "signal_green_share",
  "add_lane",
  "remove_lane",
  "ban_turn",
  "allow_turn",
  "split_road",
  "close_road",
  "reverse_lane_peak",
];

const valid: Validation = { ok: true };
const reject = (reason: string): Validation => ({ ok: false, reason });
// Only checked strings go into a reason; anything else could throw when turned into text.
const show = (v: unknown): string => (typeof v === "string" ? v : "(not a string)");
const isPositiveInt = (v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v > 0;

// Checks a change that may have come from outside (Gemini JSON) against the network. Never throws.
export function validateChange(net: Network, change: unknown, bbox: BBox): Validation {
  if (typeof change !== "object" || change === null) return reject("Change must be an object with a type.");
  const c = change as Record<string, unknown>;
  if (typeof c.type !== "string" || !CHANGE_TYPES.includes(c.type)) {
    return reject(`Unknown change type: ${show(c.type)}.`);
  }
  const linkOf = (key: string) => net.links.find((l) => l.id === c[key]);

  switch (c.type) {
    case "signal_green_share": {
      const l = linkOf("link");
      if (!l) return reject(`Unknown link: ${show(c.link)}.`);
      if (typeof c.share !== "number" || !(c.share >= 0.1 && c.share <= 0.8)) {
        return reject("Green share must be a number from 0.1 to 0.8.");
      }
      const junction = net.nodes.find((n) => n.id === l.to);
      if (!junction?.signalised && l.greenShare === undefined) {
        return reject(`Link ${l.id} does not approach a signalised junction.`);
      }
      return valid;
    }
    case "add_lane":
    case "remove_lane": {
      const l = linkOf("link");
      if (!l) return reject(`Unknown link: ${show(c.link)}.`);
      if (c.count !== undefined && !isPositiveInt(c.count)) return reject("Lane count must be a whole number of 1 or more.");
      const count = (c.count as number | undefined) ?? 1;
      if (c.type === "remove_lane" && l.lanes - count < 1) {
        return reject(`Link ${l.id} has ${l.lanes} lane(s); at least one must stay. Use close_road to close it.`);
      }
      return valid;
    }
    case "ban_turn":
    case "allow_turn": {
      const from = linkOf("from");
      const to = linkOf("to");
      if (!from) return reject(`Unknown link: ${show(c.from)}.`);
      if (!to) return reject(`Unknown link: ${show(c.to)}.`);
      if (from.to !== to.from) return reject(`Links ${from.id} and ${to.id} do not meet at a junction.`);
      if (isUTurn(from, to)) return reject("U-turns are never allowed in the model, so they cannot be banned or allowed.");
      const banned = net.bannedTurns.some((t) => t.from === from.id && t.to === to.id);
      if (c.type === "ban_turn" && banned) return reject(`Turn ${from.id} to ${to.id} is already banned.`);
      if (c.type === "allow_turn" && !banned) return reject(`Turn ${from.id} to ${to.id} is not banned.`);
      return valid;
    }
    case "split_road": {
      const from = net.nodes.find((n) => n.id === c.from);
      const to = net.nodes.find((n) => n.id === c.to);
      if (!from) return reject(`Unknown node: ${show(c.from)}.`);
      if (!to) return reject(`Unknown node: ${show(c.to)}.`);
      if (from.id === to.id) return reject("A split road must join two different nodes, not the same one.");
      if (!inBox(from, bbox) || !inBox(to, bbox)) return reject("Both ends of a split road must be inside the box.");
      const distance = distanceM(from, to);
      if (!(distance < SPLIT_MAX_DISTANCE_M)) {
        return reject(`Split road ends are ${Math.round(distance)} m apart; the limit is ${SPLIT_MAX_DISTANCE_M} m.`);
      }
      if (!isPositiveInt(c.lanes)) return reject("Split road lanes must be a whole number of 1 or more.");
      return valid;
    }
    case "close_road": {
      const l = linkOf("link");
      if (!l) return reject(`Unknown link: ${show(c.link)}.`);
      if (c.lanes === undefined) return valid;
      if (c.lanes !== 1) return reject("close_road lanes must be 1 (one lane), or left out to close the whole road.");
      if (l.lanes <= 1) return reject(`Link ${l.id} has one lane; close the whole road instead.`);
      return valid;
    }
    case "reverse_lane_peak": {
      const l = linkOf("link");
      if (!l) return reject(`Unknown link: ${show(c.link)}.`);
      const opposite = oppositeOf(net, l);
      if (!opposite) return reject(`Link ${l.id} has no opposite-direction link to take a lane from.`);
      if (opposite.lanes <= 1) return reject(`The opposite link ${opposite.id} has only one lane.`);
      return valid;
    }
  }
  return reject(`Unknown change type: ${c.type}.`);
}

// Applies a change that has passed validateChange. Returns a new network; the input is not modified.
export function applyChange(net: Network, change: Change): Network {
  const next: Network = {
    nodes: net.nodes,
    links: net.links.map((l) => ({ ...l })),
    bannedTurns: net.bannedTurns.map((t) => ({ ...t })),
    entries: [...net.entries],
    exits: [...net.exits],
  };
  const edit = (id: LinkId, fn: (l: Link) => void) => {
    const l = next.links.find((x) => x.id === id);
    if (l) fn(l);
  };

  switch (change.type) {
    case "signal_green_share":
      edit(change.link, (l) => (l.greenShare = change.share));
      break;
    case "add_lane":
      edit(change.link, (l) => (l.lanes += change.count ?? 1));
      break;
    case "remove_lane":
      edit(change.link, (l) => (l.lanes -= change.count ?? 1));
      break;
    case "ban_turn":
      next.bannedTurns.push({ from: change.from, to: change.to });
      break;
    case "allow_turn":
      next.bannedTurns = next.bannedTurns.filter((t) => turnKey(t.from, t.to) !== turnKey(change.from, change.to));
      break;
    case "split_road": {
      const from = net.nodes.find((n) => n.id === change.from)!;
      const to = net.nodes.find((n) => n.id === change.to)!;
      next.links.push({
        id: uniqueId(net, `split:${from.id}-${to.id}`),
        from: from.id,
        to: to.id,
        lengthM: distanceM(from, to) * SPLIT_DETOUR_FACTOR,
        lanes: change.lanes,
        freeSpeedKmh: SPLIT_SPEED_KMH,
        capacityPerLaneVph: SPLIT_CAPACITY_PER_LANE_VPH,
        geometry: [
          [from.lng, from.lat],
          [to.lng, to.lat],
        ],
      });
      break;
    }
    case "close_road":
      if (change.lanes === 1) {
        edit(change.link, (l) => (l.lanes -= 1));
      } else {
        next.links = next.links.filter((l) => l.id !== change.link);
        next.bannedTurns = next.bannedTurns.filter((t) => t.from !== change.link && t.to !== change.link);
      }
      break;
    case "reverse_lane_peak": {
      const l = next.links.find((x) => x.id === change.link)!;
      const opposite = oppositeOf(next, l)!;
      l.lanes += 1;
      opposite.lanes -= 1;
      break;
    }
  }
  return next;
}

function oppositeOf(net: Network, l: Link): Link | undefined {
  return net.links.find((o) => o.from === l.to && o.to === l.from);
}

function uniqueId(net: Network, base: string): LinkId {
  const taken = new Set(net.links.map((l) => l.id));
  let id = base;
  for (let i = 2; taken.has(id); i++) id = `${base}-${i}`;
  return id;
}

function inBox(n: RoadNode, [west, south, east, north]: BBox): boolean {
  return n.lng >= west && n.lng <= east && n.lat >= south && n.lat <= north;
}

export function distanceM(a: { lat: number; lng: number }, b: { lat: number; lng: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(h));
}
