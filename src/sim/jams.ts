import type { AssignResult } from "./assign";
import { freeTimeSec } from "./network";
import type { Link, Network } from "./network";

/** A link at least this full is a jam. */
export const JAM_VC = 0.9;

export type RankedJam = { link: Link; vc: number; delayVehHours: number };

/**
 * Links at least 90% full, most vehicle-hours of delay first (flow x (time - free-flow time)), so a long
 * busy road leads over a short stub that is fuller. On equal delay the fuller link comes first. A link counts
 * as a jam when its fullness rounds to 90% or more (so 89.5% does); vc is that rounded value.
 */
export function rankJams(net: Network, result: AssignResult): RankedJam[] {
  return net.links
    .map((link) => {
      const rawVc = result.linkVc[link.id] ?? 0;
      const time = result.linkTimesSec[link.id] ?? freeTimeSec(link);
      const delayVehHours = ((result.linkFlows[link.id] ?? 0) * Math.max(0, time - freeTimeSec(link))) / 3600;
      return { link, rawVc, vc: Math.round(rawVc * 100) / 100, delayVehHours };
    })
    .filter((j) => j.vc >= JAM_VC)
    .sort((a, b) => b.delayVehHours - a.delayVehHours || b.rawVc - a.rawVc)
    .map(({ link, vc, delayVehHours }) => ({ link, vc, delayVehHours }));
}
