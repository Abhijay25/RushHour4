import { describe, expect, it } from "vitest";
import { assign } from "../../src/sim/assign";
import { applyChange } from "../../src/sim/changes";
import type { Demand, Link } from "../../src/sim/network";
import { grid, link, network, node } from "./helpers";

describe("assign", () => {
  it("puts all flow on a single link, with the BPR travel time", () => {
    // 1000 m at 36 km/h is 100 s free flow; 500 vph on 1000 vph capacity.
    const net = network([link("ab", "A", "B")]);
    const result = assign(net, [{ from: "A", to: "B", vph: 500 }]);

    expect(result.linkFlows.ab).toBeCloseTo(500, 6);
    expect(result.linkTimesSec.ab).toBeCloseTo(100 * (1 + 0.15 * 0.5 ** 4), 6);
    expect(result.odTimesSec).toEqual([
      { from: "A", to: "B", vph: 500, timeSec: expect.closeTo(100.9375, 6) },
    ]);
    expect(result.totalVehHours).toBeCloseTo((500 * 100.9375) / 3600, 6);
  });

  it("uses green share in capacity", () => {
    const net = network([link("ab", "A", "B", { greenShare: 0.5 })]);
    const result = assign(net, [{ from: "A", to: "B", vph: 500 }]);
    // capacity 1000 x 0.5 = 500, so v/c = 1
    expect(result.linkTimesSec.ab).toBeCloseTo(100 * 1.15, 6);
  });

  describe("signalised approach with no green share of its own", () => {
    const signalised = () =>
      network([link("ab", "A", "B")], { nodes: [node("A"), node("B", 1.3, 103.8, true)] });
    const demand: Demand = [{ from: "A", to: "B", vph: 400 }];

    it("runs at the default 0.45 share", () => {
      const result = assign(signalised(), demand);
      expect(result.linkVc.ab).toBeCloseTo(400 / 450, 6);
      expect(result.linkTimesSec.ab).toBeCloseTo(100 * (1 + 0.15 * (400 / 450) ** 4), 6);
    });

    it("gets less full when its green share is raised to 0.8", () => {
      const raised = applyChange(signalised(), { type: "signal_green_share", link: "ab", share: 0.8 });
      expect(assign(raised, demand).linkVc.ab).toBeCloseTo(0.5, 6);
    });

    it("applies to a new split road that ends at a signal", () => {
      const net = signalised();
      const split = applyChange(net, { type: "split_road", from: "A", to: "B", lanes: 1 });
      const added = split.links.find((l) => l.id.startsWith("split:"))!;
      const result = assign(split, demand);
      const capacity = 1800 * 0.45;
      expect(result.linkVc[added.id]).toBeCloseTo(result.linkFlows[added.id] / capacity, 6);
    });
  });

  it("splits flow 50/50 over two identical parallel routes", () => {
    const net = network([link("r1", "A", "B"), link("r2", "A", "B")]);
    const result = assign(net, [{ from: "A", to: "B", vph: 1500 }]);

    expect(Math.abs(result.linkFlows.r1 - 750)).toBeLessThan(7.5);
    expect(Math.abs(result.linkFlows.r2 - 750)).toBeLessThan(7.5);
    expect(result.gap).toBeLessThan(0.005);
  });

  describe("Braess's paradox", () => {
    // Textbook version: S-A and B-E cost flow/100 minutes, A-E and S-B cost 45 minutes.
    const minutes = (m: number) => m * 60;
    const costFn = (l: Link, flow: number) =>
      l.id === "SA" || l.id === "BE" ? minutes(flow / 100) : l.id === "AB" ? 0 : minutes(45);
    const demand: Demand = [{ from: "S", to: "E", vph: 4000 }];
    const base = [link("SA", "S", "A"), link("AE", "A", "E"), link("SB", "S", "B"), link("BE", "B", "E")];

    it("is 65 minutes per driver on the two-route network", () => {
      const result = assign(network(base), demand, { costFn });
      expect(result.odTimesSec[0].timeSec / 60).toBeCloseTo(65, 0);
      expect(result.linkFlows.SA).toBeCloseTo(2000, -1);
      expect(result.linkFlows.SB).toBeCloseTo(2000, -1);
    });

    it("becomes 80 minutes per driver when a zero-cost A-B link is added", () => {
      const result = assign(network([...base, link("AB", "A", "B")]), demand, { costFn });
      expect(result.odTimesSec[0].timeSec / 60).toBeCloseTo(80, 0);
      expect(result.linkFlows.AB).toBeCloseTo(4000, -1);
      expect(result.totalVehHours / 4000).toBeGreaterThan(65 / 60);
    });
  });

  it("moves all of a closed link's flow to the alternative", () => {
    const net = network([link("short", "A", "B"), link("long", "A", "B", { lengthM: 1200 })]);
    const demand: Demand = [{ from: "A", to: "B", vph: 1600 }];
    const before = assign(net, demand);
    expect(before.linkFlows.short).toBeGreaterThan(100);
    expect(before.linkFlows.long).toBeGreaterThan(100);

    const after = assign(applyChange(net, { type: "close_road", link: "short" }), demand);
    expect(after.linkFlows.short).toBeUndefined();
    expect(after.linkFlows.long).toBeCloseTo(1600, 6);
  });

  it("never uses a banned turn, even when it is the shortest path", () => {
    // O-X-D is the shortest; the turn ox > xd is banned, so traffic goes O-X-Z-D or O-Y-D.
    const net = network(
      [
        link("ox", "O", "X"),
        link("xd", "X", "D"),
        link("xz", "X", "Z", { lengthM: 1500 }),
        link("zd", "Z", "D", { lengthM: 1500 }),
        link("oy", "O", "Y", { lengthM: 2000 }),
        link("yd", "Y", "D", { lengthM: 2000 }),
      ],
      { bannedTurns: [{ from: "ox", to: "xd" }] },
    );
    const result = assign(net, [{ from: "O", to: "D", vph: 900 }]);

    expect(result.linkFlows.xd).toBe(0);
    expect(result.linkFlows.zd + result.linkFlows.yd).toBeCloseTo(900, 6);
  });

  it("never makes a U-turn", () => {
    // oa > ad is banned, so reaching D through A needs a U-turn at B (oa, ab, ba, ad),
    // which is far shorter than the direct od link but must not be used.
    const net = network(
      [
        link("oa", "O", "A", { lengthM: 10 }),
        link("ab", "A", "B", { lengthM: 10 }),
        link("ba", "B", "A", { lengthM: 10 }),
        link("ad", "A", "D", { lengthM: 10 }),
        link("od", "O", "D", { lengthM: 3000 }),
      ],
      { bannedTurns: [{ from: "oa", to: "ad" }] },
    );
    const result = assign(net, [{ from: "O", to: "D", vph: 100 }]);
    expect(result.linkFlows.ba).toBe(0);
    expect(result.linkFlows.od).toBeCloseTo(100, 6);
  });

  it("reports trip pairs with no route as unroutable and leaves them out of the flows", () => {
    const net = network([link("ab", "A", "B"), link("cd", "C", "D")]);
    const result = assign(net, [
      { from: "A", to: "B", vph: 100 },
      { from: "A", to: "D", vph: 50 },
    ]);
    expect(result.unroutable).toEqual([{ from: "A", to: "D", vph: 50 }]);
    expect(result.odTimesSec.map((o) => o.to)).toEqual(["B"]);
    expect(result.linkFlows.ab).toBeCloseTo(100, 6);
  });

  it("converges under 0.005 gap on a 300-link grid in under 1 s", () => {
    const net = grid(10); // 360 links
    expect(net.links.length).toBeGreaterThanOrEqual(300);
    const demand: Demand = [];
    for (const from of net.entries) {
      for (const to of net.exits) if (from !== to) demand.push({ from, to, vph: 40 });
    }

    const started = performance.now();
    const result = assign(net, demand);
    const elapsed = performance.now() - started;

    expect(result.gap).toBeLessThan(0.005);
    expect(result.iterations).toBeLessThan(200);
    expect(elapsed).toBeLessThan(1000);
  });
});
