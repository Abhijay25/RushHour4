import type { AssignResult } from "./assign";
import type { LinkId, Network, NodeId } from "./network";

export type OdChange = { from: NodeId; to: NodeId; deltaSec: number };

export type Score = {
  totalVehHoursChangePct: number;
  topOdChanges: OdChange[];
  worstOd: OdChange | null;
  newHotspots: LinkId[];
  // Trip pairs that had a route in the baseline and have none after the change. Their drivers
  // drop out of the total, so a change that loses any cannot be ranked on its savings.
  lostOds: { from: NodeId; to: NodeId; vph: number }[];
};

export const HOTSPOT_BEFORE_BELOW = 0.85;
export const HOTSPOT_AFTER_ABOVE = 0.9;
export const HOTSPOT_RANK_MARGIN_PCT = 5;
const TOP_OD_COUNT = 5;

// `net` is the network `after` was assigned on; a link that is new there counts as empty before.
export function score(baseline: AssignResult, after: AssignResult, net: Network): Score {
  const totalVehHoursChangePct =
    baseline.totalVehHours > 0 ? ((after.totalVehHours - baseline.totalVehHours) / baseline.totalVehHours) * 100 : 0;

  const afterTimes = new Map(after.odTimesSec.map((o) => [`${o.from}>${o.to}`, o.timeSec]));
  const changes: (OdChange & { vph: number })[] = [];
  for (const o of baseline.odTimesSec) {
    const timeSec = afterTimes.get(`${o.from}>${o.to}`);
    if (timeSec !== undefined) changes.push({ from: o.from, to: o.to, vph: o.vph, deltaSec: timeSec - o.timeSec });
  }
  const strip = ({ from, to, deltaSec }: OdChange): OdChange => ({ from, to, deltaSec });
  const topOdChanges = [...changes].sort((a, b) => b.vph - a.vph).slice(0, TOP_OD_COUNT).map(strip);
  const worst = changes.reduce<(typeof changes)[number] | null>((w, c) => (!w || c.deltaSec > w.deltaSec ? c : w), null);

  const newHotspots = net.links
    .filter((l) => (baseline.linkVc[l.id] ?? 0) < HOTSPOT_BEFORE_BELOW && (after.linkVc[l.id] ?? 0) > HOTSPOT_AFTER_ABOVE)
    .map((l) => l.id);

  return {
    totalVehHoursChangePct,
    topOdChanges,
    worstOd: worst && strip(worst),
    newHotspots,
    lostOds: after.unroutable.filter((u) => baseline.odTimesSec.some((o) => o.from === u.from && o.to === u.to)),
  };
}

// Biggest saving first. A result with a new hotspot drops below hotspot-free results whose
// totals are within 5 percentage points of it. Results that lose a trip pair's route come last.
export function rank<T extends Pick<Score, "totalVehHoursChangePct" | "newHotspots" | "lostOds">>(results: T[]): T[] {
  const lost = (r: T) => Number(r.lostOds.length > 0);
  const hot = (r: T) => Number(r.newHotspots.length > 0);
  const key = (r: T) => r.totalVehHoursChangePct + hot(r) * HOTSPOT_RANK_MARGIN_PCT;
  return [...results].sort((a, b) => lost(a) - lost(b) || key(a) - key(b) || hot(a) - hot(b));
}
