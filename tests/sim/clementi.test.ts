import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assign } from "../../src/sim/assign";
import { estimateDemand } from "../../src/sim/demand";
import { freeTimeSec } from "../../src/sim/network";
import { rankJams } from "../../src/sim/jams";
import { networkFromOverpass, type OverpassJson } from "../../src/sim/osm";

// Real roads around Clementi Ave 3 and Commonwealth Ave West, from Overpass on 2026-12-05.
const json = JSON.parse(readFileSync(new URL("../fixtures/overpass-clementi.json", import.meta.url), "utf8")) as OverpassJson;
const net = networkFromOverpass(json, [103.759, 1.31, 103.77, 1.32]);
const result = assign(net, estimateDemand(net, { hour: 18 }));
const vc = (type: RegExp) => net.links.filter((l) => type.test(l.roadType ?? "")).map((l) => result.linkVc[l.id] ?? 0);

describe("evening-peak baseline on real Clementi roads, without observed speeds", () => {
  it("routes every trip", () => {
    expect(result.unroutable).toEqual([]);
  });

  it("has its worst main road between 95% and 130% full", () => {
    const worst = Math.max(...vc(/^(trunk|primary|secondary|tertiary)$/));
    expect(worst).toBeGreaterThanOrEqual(0.95);
    expect(worst).toBeLessThanOrEqual(1.3);
  });

  it("has at least 95% of residential links under 70% full", () => {
    const res = vc(/^(residential|unclassified)$/);
    expect(res.filter((v) => v < 0.7).length / res.length).toBeGreaterThanOrEqual(0.95);
  });

  it("spends at most twice the free-flow vehicle-hours", () => {
    // At 130% full a link takes 1.43x its free-flow time (BPR), so a box whose worst roads are at that level
    // should average well under 2x. Over 2x means most roads are jammed, which a normal evening is not.
    const freeFlowHours = net.links.reduce((s, l) => s + ((result.linkFlows[l.id] ?? 0) * freeTimeSec(l)) / 3600, 0);
    expect(result.totalVehHours).toBeGreaterThan(freeFlowHours);
    expect(result.totalVehHours).toBeLessThanOrEqual(2 * freeFlowHours);
  });

  it("leads the jams with a primary road or bigger, not a short side-street stub", () => {
    const first = rankJams(net, result)[0];
    expect(first.link.roadType).toMatch(/^(motorway|trunk|primary)$/);
  });
});
