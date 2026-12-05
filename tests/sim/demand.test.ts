import { describe, expect, it, vi } from "vitest";
import { assign } from "../../src/sim/assign";
import type { Demand, Link, LinkId, Network, RoadNode } from "../../src/sim/network";
import { applyTurnCounts, calibrate, estimateDemand, speedsFromSegments, type AssignFn } from "../../src/sim/demand";

const node = (id: string, lat: number, lng: number): RoadNode => ({ id, lat, lng });
function road(id: string, from: RoadNode, to: RoadNode, extra: Partial<Link> = {}): Link {
  return {
    id, from: from.id, to: to.id, lengthM: 300, lanes: 2, freeSpeedKmh: 60, capacityPerLaneVph: 1800,
    geometry: [[from.lng, from.lat], [to.lng, to.lat]], ...extra,
  };
}

/**
 * A crossroads J with four arms that leave the box: west W and east E are two-way on Main Road (way 1),
 * north N is two-way on North Road (way 2) with 1 lane, south S is an exit-only one-way (way 3).
 */
const J = node("J", 1.315, 103.765);
const W = node("W", 1.315, 103.76);
const E = node("E", 1.315, 103.77);
const N = node("N", 1.32, 103.765);
const S = node("S", 1.31, 103.765);
const cross: Network = {
  nodes: [J, W, E, N, S],
  links: [
    road("W-J", W, J, { osmWayId: 1, name: "Main Road" }), road("J-W", J, W, { osmWayId: 1, name: "Main Road" }),
    road("E-J", E, J, { osmWayId: 1, name: "Main Road" }), road("J-E", J, E, { osmWayId: 1, name: "Main Road" }),
    road("N-J", N, J, { osmWayId: 2, lanes: 1 }), road("J-N", J, N, { osmWayId: 2, lanes: 1 }),
    road("J-S", J, S, { osmWayId: 3 }),
  ],
  bannedTurns: [],
  entries: ["E", "N", "W"],
  exits: ["E", "N", "S", "W"],
};
const rowsFrom = (d: Demand, from: string) => d.filter((r) => r.from === from);
const total = (d: Demand) => d.reduce((s, r) => s + r.vph, 0);

describe("estimateDemand", () => {
  it("gives an entry at free-flow speed no flow, and one at a jam speed its capacity", () => {
    const free = estimateDemand(cross, { speedsKmh: { "W-J": 60 }, hour: 12 });
    expect(total(rowsFrom(free, "W"))).toBe(0);
    const jam = estimateDemand(cross, { speedsKmh: { "W-J": 8 }, hour: 12 });
    expect(total(rowsFrom(jam, "W"))).toBeCloseTo(3600, 6);
  });

  it("takes flow from speed by Greenshields with a jam density of 150 per lane, capped at capacity", () => {
    // 45 km/h of 60: density 150 x (1 - 45/60) = 37.5 per lane, flow 45 x 37.5 = 1687.5 per lane, 2 lanes.
    const d = estimateDemand(cross, { speedsKmh: { "W-J": 45 }, hour: 12 });
    expect(total(rowsFrom(d, "W"))).toBeCloseTo(3375, 6);
    // 40 km/h of 60 on 1 lane: 40 x 50 = 2000, above the 1800 capacity.
    const capped = estimateDemand(cross, { speedsKmh: { "N-J": 40 }, hour: 12 });
    expect(total(rowsFrom(capped, "N"))).toBeCloseTo(1800, 6);
  });

  it("uses 70% of capacity at peak hours and 35% otherwise when there is no speed", () => {
    for (const [hour, share] of [[7, 0.7], [8, 0.7], [9, 0.35], [12, 0.35], [17, 0.7], [19, 0.7], [20, 0.35]]) {
      expect(total(rowsFrom(estimateDemand(cross, { hour }), "W")), `hour ${hour}`).toBeCloseTo(3600 * share, 6);
    }
  });

  it("spreads an entry's flow over exits in proportion to exit capacity, never back out the same road", () => {
    const d = estimateDemand(cross, { hour: 8 });
    const fromW = rowsFrom(d, "W");
    expect(fromW.map((r) => r.to).sort()).toEqual(["E", "N", "S"]);
    // Exit capacities E 3600, N 1800, S 3600.
    const vph = Object.fromEntries(fromW.map((r) => [r.to, r.vph]));
    expect(vph.E).toBeCloseTo(2520 * 0.4, 6);
    expect(vph.N).toBeCloseTo(2520 * 0.2, 6);
    expect(vph.S).toBeCloseTo(2520 * 0.4, 6);
    for (const r of d) expect(r.to, `${r.from} -> ${r.to}`).not.toBe(r.from);
  });

  it("does not send traffic out the other carriageway of the road it came in on", () => {
    // A dual carriageway crossing the edge as two one-way ways a few metres apart, same name.
    const inn = node("in", 1.315, 103.76);
    const out = node("out", 1.31505, 103.76);
    const far = node("far", 1.315, 103.77);
    const net: Network = {
      nodes: [inn, out, far, J],
      links: [
        road("in-J", inn, J, { osmWayId: 10, name: "Dual Road" }), road("J-out", J, out, { osmWayId: 11, name: "Dual Road" }),
        road("J-far", J, far, { osmWayId: 12 }),
      ],
      bannedTurns: [], entries: ["in"], exits: ["far", "out"],
    };
    expect(estimateDemand(net, { hour: 8 }).map((r) => r.to)).toEqual(["far"]);
  });
});

/** Fake equilibrium: every trip uses one link per pair, time from the BPR formula on that link. */
const bprAssign: AssignFn = (net, demand) => {
  const flow: Record<LinkId, number> = {};
  for (const r of demand) {
    const l = net.links.find((x) => x.from === r.from && x.to === r.to)!;
    flow[l.id] = (flow[l.id] ?? 0) + r.vph;
  }
  const linkTimesSec: Record<LinkId, number> = {};
  for (const l of net.links) {
    const t0 = (l.lengthM / 1000 / l.freeSpeedKmh) * 3600;
    linkTimesSec[l.id] = t0 * (1 + 0.15 * ((flow[l.id] ?? 0) / (l.lanes * l.capacityPerLaneVph)) ** 4);
  }
  return { linkTimesSec };
};

describe("calibrate", () => {
  const A = node("A", 1.315, 103.76);
  const B = node("B", 1.315, 103.77);
  const C = node("C", 1.32, 103.76);
  const D = node("D", 1.32, 103.77);
  const net: Network = {
    nodes: [A, B, C, D],
    links: [road("A-B", A, B, { lengthM: 1000 }), road("C-D", C, D, { lengthM: 1000, lanes: 1 })],
    bannedTurns: [], entries: ["A", "C"], exits: ["B", "D"],
  };
  const demand: Demand = [{ from: "A", to: "B", vph: 3000 }, { from: "C", to: "D", vph: 1400 }];
  const speedAt = (scale: number) => {
    const times = bprAssign(net, demand.map((r) => ({ ...r, vph: r.vph * scale }))).linkTimesSec;
    return Object.fromEntries(net.links.map((l) => [l.id, (l.lengthM / times[l.id]) * 3.6]));
  };

  it("finds the scale that produced the observed speeds, and reports a full match", () => {
    const assign = vi.fn(bprAssign);
    const result = calibrate(net, demand, speedAt(1.37), assign);
    expect(result.scale).toBeCloseTo(1.37, 2);
    expect(result.matchPct).toBe(100);
    expect(assign).toHaveBeenCalled();
  });

  it("stays within 0.3 to 2.0", () => {
    expect(calibrate(net, demand, speedAt(3), bprAssign).scale).toBeCloseTo(2, 6);
    expect(calibrate(net, demand, speedAt(0.05), bprAssign).scale).toBeCloseTo(0.3, 6);
  });

  it("reports the share of observed links within 15% of the model's speed", () => {
    // C-D observed faster than its free speed, which no scale can reach; the ghost link is not in the model.
    const observed = { "A-B": speedAt(1)["A-B"], "C-D": 90, ghost: 20 };
    expect(calibrate(net, demand, observed, bprAssign)).toMatchObject({ matchPct: 50 });
  });

  it("returns scale 1 and no match without observed speeds", () => {
    const assign = vi.fn(bprAssign);
    expect(calibrate(net, demand, {}, assign)).toEqual({ scale: 1, matchPct: 0 });
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("applyTurnCounts", () => {
  it("scales the trips making each counted turn so they add up to the count, and leaves others alone", () => {
    const d = estimateDemand(cross, { hour: 8 });
    const counts = [{ from: "W-J", to: "J-E", vph: 500 }, { from: "N-J", to: "J-S", vph: 120 }];
    const after = applyTurnCounts(d, cross, "J", counts);
    const vph = (from: string, to: string) => after.find((r) => r.from === from && r.to === to)!.vph;
    expect(vph("W", "E")).toBeCloseTo(500, 6);
    expect(vph("N", "S")).toBeCloseTo(120, 6);
    expect(vph("W", "N")).toBeCloseTo(d.find((r) => r.from === "W" && r.to === "N")!.vph, 6);
    expect(after).toHaveLength(d.length);
  });

  it("leaves demand unchanged for a node no trip passes", () => {
    const d = estimateDemand(cross, { hour: 8 });
    expect(applyTurnCounts(d, cross, "nowhere", [{ from: "W-J", to: "J-E", vph: 1 }])).toEqual(d);
  });
});

describe("speedsFromSegments", () => {
  // Main Road eastbound and westbound between W and E; a segment's speed goes to the link it lies along.
  const along = (lat: number, lng1: number, lng2: number, speedKmh: number) => ({ lat1: lat, lng1, lat2: lat, lng2, speedKmh });
  const tenMetresNorth = 1.315 + 10 / 111_195;
  const fortyMetresNorth = 1.315 + 40 / 111_195;

  it("matches a segment to the nearest link going the same way within 30 m", () => {
    expect(speedsFromSegments(cross, [along(tenMetresNorth, 103.761, 103.763, 35)])).toEqual({ "W-J": 35 });
    expect(speedsFromSegments(cross, [along(tenMetresNorth, 103.763, 103.761, 22)])).toEqual({ "J-W": 22 });
  });

  it("ignores a segment more than 30 m away", () => {
    expect(speedsFromSegments(cross, [along(fortyMetresNorth, 103.761, 103.763, 35)])).toEqual({});
  });

  it("ignores a segment whose bearing is more than 30 degrees off", () => {
    // About 40 degrees north of east, centred on the road.
    const seg = { lat1: 1.315 - 0.0004, lng1: 103.7615, lat2: 1.315 + 0.0004, lng2: 103.7625, speedKmh: 30 };
    expect(speedsFromSegments(cross, [seg])).toEqual({});
    const gentle = { lat1: 1.315 - 0.0002, lng1: 103.7605, lat2: 1.315 + 0.0002, lng2: 103.7635, speedKmh: 30 };
    expect(speedsFromSegments(cross, [gentle])).toEqual({ "W-J": 30 });
  });

  it("averages several segments on one link", () => {
    expect(speedsFromSegments(cross, [along(1.315, 103.761, 103.762, 30), along(1.315, 103.762, 103.764, 50)])).toEqual({ "W-J": 40 });
  });
});

describe("estimateDemand reachability", () => {
  it("sends no trips to an exit that cannot be reached, so the model routes all of it", () => {
    // Two separate one-way roads across the box.
    const a1 = node("a1", 1.312, 103.76); const a2 = node("a2", 1.312, 103.77);
    const b1 = node("b1", 1.318, 103.77); const b2 = node("b2", 1.318, 103.76);
    const net: Network = {
      nodes: [a1, a2, b1, b2],
      links: [road("a", a1, a2, { osmWayId: 1 }), road("b", b1, b2, { osmWayId: 2 })],
      bannedTurns: [], entries: ["a1", "b1"], exits: ["a2", "b2"],
    };
    const d = estimateDemand(net, { hour: 8 });
    expect(d.map((r) => `${r.from}>${r.to}`).sort()).toEqual(["a1>a2", "b1>b2"]);
    const result = assign(net, d);
    expect(result.unroutable).toEqual([]);
    expect(result.linkFlows.a).toBeCloseTo(2520, 6);
  });

  it("sends no trips to an exit only reachable through a banned turn", () => {
    const net: Network = { ...cross, bannedTurns: [{ from: "W-J", to: "J-N" }] };
    const fromW = rowsFrom(estimateDemand(net, { hour: 8 }), "W");
    expect(fromW.map((r) => r.to).sort()).toEqual(["E", "S"]);
    expect(total(fromW)).toBeCloseTo(2520, 6);
    expect(assign(net, estimateDemand(net, { hour: 8 })).unroutable).toEqual([]);
  });
});

describe("estimateDemand on a road with a low limit", () => {
  const slow: Network = { ...cross, links: cross.links.map((l) => (l.id === "W-J" ? { ...l, freeSpeedKmh: 30 } : l)) };
  it("uses Greenshields just above half the free speed and capacity just below it", () => {
    // 16 of 30: density 150 x (1 - 16/30) = 70 per lane, flow 16 x 70 = 1120 per lane, 2 lanes.
    expect(total(rowsFrom(estimateDemand(slow, { speedsKmh: { "W-J": 16 }, hour: 12 }), "W"))).toBeCloseTo(2240, 6);
    expect(total(rowsFrom(estimateDemand(slow, { speedsKmh: { "W-J": 14 }, hour: 12 }), "W"))).toBeCloseTo(3600, 6);
  });
});

describe("calibrate ties and the real model", () => {
  it("keeps scale 1 when every scale fits equally well", () => {
    const A = node("A", 1.315, 103.76);
    const B = node("B", 1.315, 103.77);
    const net: Network = { nodes: [A, B], links: [road("A-B", A, B, { lengthM: 1000 })], bannedTurns: [], entries: ["A"], exits: ["B"] };
    expect(calibrate(net, [], { "A-B": 60 }, (n, d) => assign(n, d))).toEqual({ scale: 1, matchPct: 100 });
  });

  it("finds a known scale with the real assignment on two competing routes", () => {
    const O = node("O", 1.315, 103.76); const M1 = node("M1", 1.318, 103.765); const M2 = node("M2", 1.312, 103.765);
    const D = node("D", 1.315, 103.77);
    const net: Network = {
      nodes: [O, M1, M2, D],
      links: [
        road("O-M1", O, M1, { lengthM: 600, lanes: 1 }), road("M1-D", M1, D, { lengthM: 600, lanes: 1 }),
        road("O-M2", O, M2, { lengthM: 800, lanes: 1 }), road("M2-D", M2, D, { lengthM: 800, lanes: 1 }),
      ],
      bannedTurns: [], entries: ["O"], exits: ["D"],
    };
    const demand: Demand = [{ from: "O", to: "D", vph: 2000 }];
    const times = assign(net, [{ from: "O", to: "D", vph: 2000 * 1.3 }]).linkTimesSec;
    const observed = Object.fromEntries(net.links.map((l) => [l.id, (l.lengthM / times[l.id]) * 3.6]));
    const result = calibrate(net, demand, observed, (n, d) => assign(n, d));
    expect(result.scale).toBeCloseTo(1.3, 1);
    expect(result.matchPct).toBe(100);
  });
});
