import type { AssignResult } from "./assign";
import { freeTimeSec } from "./network";
import type { Link, Network } from "./network";

/** A link at least this full is a jam. */
export const JAM_VC = 0.9;

export type RankedJam = { link: Link; vc: number; delayVehHours: number };

/**
 * Links at least 90% full, most vehicle-hours of delay first (flow x (time - free-flow time)), so a long
 * busy road leads over a short stub that is fuller. On equal delay the fuller link comes first.
 * vc is rounded to 2 decimals.
 */
export function rankJams(net: Network, result: AssignResult): RankedJam[] {
  return net.links
    .map((link) => {
      const vc = Math.round((result.linkVc[link.id] ?? 0) * 100) / 100;
      const time = result.linkTimesSec[link.id] ?? freeTimeSec(link);
      const delayVehHours = ((result.linkFlows[link.id] ?? 0) * Math.max(0, time - freeTimeSec(link))) / 3600;
      return { link, vc, delayVehHours };
    })
    .filter((j) => j.vc >= JAM_VC)
    .sort((a, b) => b.delayVehHours - a.delayVehHours || b.vc - a.vc);
}
