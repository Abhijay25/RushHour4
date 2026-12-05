import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { assign } from "../../src/sim/assign";
import type { Network, NodeId } from "../../src/sim/network";
import type { BBox } from "../../src/sim/changes";
import { linkDisplayName, networkFromOverpass, type OverpassJson } from "../../src/sim/osm";

const fixture = JSON.parse(readFileSync(new URL("../fixtures/overpass-small.json", import.meta.url), "utf8")) as OverpassJson;
const box: BBox = [103.76, 1.31, 103.77, 1.32];

const linksBetween = (net: Network, from: NodeId, to: NodeId) => net.links.filter((l) => l.from === from && l.to === to);
const link = (net: Network, from: NodeId, to: NodeId) => {
  const found = linksBetween(net, from, to);
  expect(found, `one link ${from} -> ${to}`).toHaveLength(1);
  return found[0];
};

/** A two-node way from (lat, lng) a to b, plus its nodes. */
function oneWay(tags: Record<string, string>, a = [1.315, 103.762], b = [1.315, 103.768]): OverpassJson {
  return {
    elements: [
      { type: "node", id: 1, lat: a[0], lon: a[1] },
      { type: "node", id: 2, lat: b[0], lon: b[1] },
      { type: "way", id: 9, nodes: [1, 2], tags },
    ],
  };
}

describe("networkFromOverpass on the small fixture", () => {
  const net = networkFromOverpass(fixture, box);
  const edge = net.entries[0];

  it("splits ways at shared nodes so junctions become nodes", () => {
    expect(net.nodes.map((n) => n.id).sort()).toEqual(["1", "10", "11", "20", "21", "30", edge].sort());
    expect(net.nodes.find((n) => n.id === "13")).toBeUndefined();
    expect(net.links).toHaveLength(12);
  });

  it("gives a two-way road a link each way, a one-way road one link, and reverses oneway=-1", () => {
    expect(linksBetween(net, "10", "1")).toHaveLength(1);
    expect(linksBetween(net, "1", "10")).toHaveLength(1);
    expect(linksBetween(net, "21", "30")).toHaveLength(1);
    expect(linksBetween(net, "30", "21")).toHaveLength(0);
    expect(linksBetween(net, "10", "30")).toHaveLength(1);
    expect(linksBetween(net, "30", "10")).toHaveLength(0);
  });

  it("splits lanes between directions, uses lanes:forward/backward, and defaults by type", () => {
    expect(link(net, "10", "1").lanes).toBe(2);
    expect(link(net, "1", "10").lanes).toBe(2);
    expect(link(net, "20", "1").lanes).toBe(2);
    expect(link(net, "1", "20").lanes).toBe(1);
    expect(link(net, "21", "30").lanes).toBe(1);
    expect(link(net, "11", edge).lanes).toBe(2);
  });

  it("takes speed from maxspeed, else the type default, and capacity per lane by type", () => {
    expect(link(net, "10", "1")).toMatchObject({ freeSpeedKmh: 60, capacityPerLaneVph: 1800, name: "Main Road", osmWayId: 101 });
    expect(link(net, "20", "1")).toMatchObject({ freeSpeedKmh: 50, capacityPerLaneVph: 1200 });
    expect(link(net, "21", "30")).toMatchObject({ freeSpeedKmh: 40, capacityPerLaneVph: 1200 });
    expect(link(net, "11", edge)).toMatchObject({ freeSpeedKmh: 50, capacityPerLaneVph: 1800 });
  });

  it("keeps the geometry as [lng, lat] in travel direction and the length in metres", () => {
    const east = link(net, "1", "11");
    expect(east.geometry).toEqual([[103.765, 1.315], [103.7678, 1.315], [103.768, 1.315]]);
    expect(east.lengthM).toBeGreaterThan(330);
    expect(east.lengthM).toBeLessThan(336);
    expect(link(net, "11", "1").geometry).toEqual([[103.768, 1.315], [103.7678, 1.315], [103.765, 1.315]]);
  });

  it("drops footways", () => {
    expect(net.links.some((l) => l.osmWayId === 106)).toBe(false);
  });

  it("marks signal nodes and nodes within 30 m of a signal on the same way, and gives the main road more green", () => {
    const signalised = net.nodes.filter((n) => n.signalised).map((n) => n.id).sort();
    expect(signalised).toEqual(["1", "11"]);
    for (const l of net.links) {
      // Node 1: Main Road (primary) meets Cross Street (tertiary), two ranks apart.
      if (l.to === "1") expect(l.greenShare, l.id).toBeCloseTo(l.roadType === "primary" ? 0.6 : 0.3, 9);
      // Node 11: Main Road and Edge Road arrive head on, one phase, so the default.
      else if (l.to === "11") expect(l.greenShare, l.id).toBe(0.45);
      else expect(l.greenShare, l.id).toBeUndefined();
    }
  });

  it("splits one cycle between the main road and all smaller roads where three ranks meet", () => {
    const json: OverpassJson = { elements: [
      { type: "node", id: 1, lat: 1.315, lon: 103.762 }, { type: "node", id: 2, lat: 1.315, lon: 103.765, tags: { highway: "traffic_signals" } },
      { type: "node", id: 3, lat: 1.312, lon: 103.765 }, { type: "node", id: 4, lat: 1.318, lon: 103.765 },
      { type: "way", id: 9, nodes: [1, 2], tags: { highway: "primary", oneway: "yes" } },
      { type: "way", id: 10, nodes: [3, 2], tags: { highway: "secondary", oneway: "yes" } },
      { type: "way", id: 11, nodes: [4, 2], tags: { highway: "residential", oneway: "yes" } },
    ] };
    const share = Object.fromEntries(networkFromOverpass(json, box).links.map((l) => [l.roadType, l.greenShare]));
    expect(share.primary).toBe(0.6);
    expect(share.secondary).toBeCloseTo(0.3, 9);
    expect(share.residential).toBeCloseTo(0.3, 9);
  });

  it("gives side roads that cannot share green a phase each, within one cycle", () => {
    // Main road both ways; a secondary road from the south and a residential road from the south-west
    // would cross each other, so three phases: main 2 parts, each side road 1 part, of 0.9.
    const json: OverpassJson = { elements: [
      { type: "node", id: 1, lat: 1.315, lon: 103.762 }, { type: "node", id: 2, lat: 1.315, lon: 103.765, tags: { highway: "traffic_signals" } },
      { type: "node", id: 3, lat: 1.312, lon: 103.765 }, { type: "node", id: 4, lat: 1.313, lon: 103.763 },
      { type: "node", id: 5, lat: 1.315, lon: 103.768 },
      { type: "way", id: 9, nodes: [1, 2, 5], tags: { highway: "primary" } },
      { type: "way", id: 10, nodes: [3, 2], tags: { highway: "secondary", oneway: "yes" } },
      { type: "way", id: 11, nodes: [4, 2], tags: { highway: "residential", oneway: "yes" } },
    ] };
    const into = networkFromOverpass(json, box).links.filter((l) => l.to === "2");
    const share = (type: string) => into.filter((l) => l.roadType === type).map((l) => l.greenShare);
    expect(share("primary")).toHaveLength(2);
    for (const v of share("primary")) expect(v).toBeCloseTo(0.45, 9);
    expect(share("secondary")[0]).toBeCloseTo(0.225, 9);
    expect(share("residential")[0]).toBeCloseTo(0.225, 9);
  });

  it("gives every approach 0.45 green where roads of one rank meet", () => {
    const json: OverpassJson = { elements: [
      { type: "node", id: 1, lat: 1.315, lon: 103.762 }, { type: "node", id: 2, lat: 1.315, lon: 103.765, tags: { highway: "traffic_signals" } },
      { type: "node", id: 3, lat: 1.315, lon: 103.768 }, { type: "node", id: 4, lat: 1.312, lon: 103.765 },
      { type: "way", id: 9, nodes: [1, 2, 3], tags: { highway: "primary", oneway: "yes" } },
      { type: "way", id: 10, nodes: [4, 2], tags: { highway: "primary_link", oneway: "yes" } },
    ] };
    const into = networkFromOverpass(json, box).links.filter((l) => l.to === "2");
    expect(into.map((l) => l.greenShare)).toEqual([0.45, 0.45]);
  });

  it("keeps the OSM road type and gives unnamed roads a readable name", () => {
    expect(link(net, "10", "1")).toMatchObject({ roadType: "primary" });
    expect(linkDisplayName(link(net, "10", "1"))).toBe("Main Road");
    const named = (highway: string) => linkDisplayName(networkFromOverpass(oneWay({ highway, oneway: "yes" }), box).links[0]);
    expect(named("residential")).toBe("Unnamed residential road");
    expect(named("unclassified")).toBe("Unnamed minor road");
    expect(named("primary")).toBe("Unnamed main road");
    expect(named("motorway_link")).toBe("Slip road");
    expect(named("secondary_link")).toBe("Slip road");
    expect(linkDisplayName({ id: "x", from: "a", to: "b", lengthM: 1, lanes: 1, freeSpeedKmh: 1, capacityPerLaneVph: 1 })).toBeNull();
  });

  it("turns a no_right_turn relation into a banned turn", () => {
    expect(net.bannedTurns).toEqual([{ from: link(net, "20", "1").id, to: link(net, "1", "11").id }]);
  });

  it("clips a road at the box edge and makes the outside end an entry and an exit", () => {
    expect(net.entries).toEqual([edge]);
    expect(net.exits).toEqual([edge]);
    const node = net.nodes.find((n) => n.id === edge)!;
    expect(node.lat).toBeCloseTo(1.315, 9);
    expect(node.lng).toBeCloseTo(103.77, 9);
    expect(link(net, "11", edge).geometry).toEqual([[103.768, 1.315], [103.77, 1.315]]);
  });
});

describe("networkFromOverpass rules", () => {
  it("drops service, footway, cycleway, path, track and private roads", () => {
    for (const tags of <Record<string, string>[]>[
      { highway: "service" }, { highway: "footway" }, { highway: "cycleway" }, { highway: "path" }, { highway: "track" },
      { highway: "residential", access: "private" },
    ]) {
      expect(networkFromOverpass(oneWay(tags), box).links, JSON.stringify(tags)).toEqual([]);
    }
  });

  it("keeps _link roads", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary_link", oneway: "yes" }), box).links).toHaveLength(1);
  });

  it("uses default lanes and speeds per direction by type", () => {
    const expected: Record<string, [number, number, number]> = {
      motorway: [3, 90, 2000], trunk: [3, 70, 2000], primary: [2, 60, 1800], secondary: [2, 50, 1800],
      tertiary: [1, 50, 1200], residential: [1, 40, 1200],
    };
    for (const [highway, [lanes, speed, cap]] of Object.entries(expected)) {
      const l = networkFromOverpass(oneWay({ highway, oneway: "yes" }), box).links[0];
      expect([l.lanes, l.freeSpeedKmh, l.capacityPerLaneVph], highway).toEqual([lanes, speed, cap]);
    }
  });

  it("gives all lanes to a one-way road's one direction", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", lanes: "3" }), box).links[0].lanes).toBe(3);
  });

  it("reads maxspeed in mph and ignores one it cannot read", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", maxspeed: "30 mph" }), box).links[0].freeSpeedKmh).toBeCloseTo(48.28, 1);
    expect(networkFromOverpass(oneWay({ highway: "primary", oneway: "yes", maxspeed: "signals" }), box).links[0].freeSpeedKmh).toBe(60);
  });

  it("does not mark a junction more than 30 m from a signal", () => {
    const json: OverpassJson = {
      elements: [
        { type: "node", id: 1, lat: 1.315, lon: 103.762 },
        { type: "node", id: 2, lat: 1.315, lon: 103.7646, tags: { highway: "traffic_signals" } },
        { type: "node", id: 3, lat: 1.315, lon: 103.765 },
        { type: "way", id: 9, nodes: [1, 2, 3], tags: { highway: "primary", oneway: "yes" } },
      ],
    };
    const net = networkFromOverpass(json, box);
    expect(net.nodes.some((n) => n.signalised)).toBe(false);
    expect(net.links[0].greenShare).toBeUndefined();
  });

  it("ignores restrictions that are not no_*", () => {
    const json = structuredClone(fixture);
    const rel = json.elements.find((e) => e.type === "relation")!;
    rel.tags = { type: "restriction", restriction: "only_straight_on" };
    expect(networkFromOverpass(json, box).bannedTurns).toEqual([]);
  });

  it("makes a one-way road entering the box an entry only, and one leaving it an exit only", () => {
    const inbound = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.755], [1.315, 103.765]), box);
    expect(inbound.entries).toHaveLength(1);
    expect(inbound.exits).toEqual([]);
    expect(inbound.links[0].from).toBe(inbound.entries[0]);

    const outbound = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.765], [1.315, 103.775]), box);
    expect(outbound.entries).toEqual([]);
    expect(outbound.exits).toHaveLength(1);
    expect(outbound.links[0].to).toBe(outbound.exits[0]);
  });

  it("clips a road that crosses the whole box at both edges", () => {
    const net = networkFromOverpass(oneWay({ highway: "primary", oneway: "yes" }, [1.315, 103.75], [1.315, 103.78]), box);
    expect(net.links).toHaveLength(1);
    expect(net.links[0].geometry).toEqual([[103.76, 1.315], [103.77, 1.315]]);
    expect(net.entries).toEqual([net.links[0].from]);
    expect(net.exits).toEqual([net.links[0].to]);
  });

  it("drops a road entirely outside the box", () => {
    expect(networkFromOverpass(oneWay({ highway: "primary" }, [1.33, 103.762], [1.33, 103.768]), box)).toEqual({
      nodes: [], links: [], bannedTurns: [], entries: [], exits: [],
    });
  });
});

type El = OverpassJson["elements"][number];
const n = (id: number, lat: number, lon: number, tags?: Record<string, string>): El => ({ type: "node", id, lat, lon, ...(tags ? { tags } : {}) });
const w = (id: number, nodes: number[], tags: Record<string, string>): El => ({ type: "way", id, nodes, tags });
const noTurn = (restriction: string, from: number, via: number, to: number): El => ({
  type: "relation", id: 900, tags: { type: "restriction", restriction },
  members: [{ type: "way", ref: from, role: "from" }, { type: "node", ref: via, role: "via" }, { type: "way", ref: to, role: "to" }],
});

describe("networkFromOverpass at the box edge", () => {
  it("makes an OSM node exactly on the edge an entry when the road comes in through it, keeping its id", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.755), n(2, 1.315, 103.76), n(3, 1.315, 103.765), w(9, [1, 2, 3], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.entries).toEqual(["2"]);
    expect(net.exits).toEqual([]);
    expect(net.links.map((l) => [l.from, l.to])).toEqual([["2", "3"]]);
  });

  it("makes an OSM node exactly on the edge an exit when the road leaves through it", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.765), n(2, 1.315, 103.77), n(3, 1.315, 103.775), w(9, [1, 2, 3], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.exits).toEqual(["2"]);
    expect(net.entries).toEqual([]);
  });

  it("keeps a junction on the edge shared with a road outside as one node", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.755), n(2, 1.315, 103.76), n(3, 1.315, 103.765), n(4, 1.32, 103.755),
      w(9, [1, 2, 3], { highway: "primary" }), w(8, [4, 2], { highway: "primary" }),
    ] }, box);
    expect(net.nodes.map((x) => x.id).sort()).toEqual(["2", "3"]);
    expect(net.entries).toEqual(["2"]);
    expect(net.exits).toEqual(["2"]);
  });

  it("leaves out a road that only touches a corner of the box", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.305, 103.755), n(2, 1.31, 103.76), n(3, 1.305, 103.765), w(9, [1, 2, 3], { highway: "primary" }),
    ] }, box);
    expect(net).toEqual({ nodes: [], links: [], bannedTurns: [], entries: [], exits: [] });
  });

  it("does not take a road that starts on the edge and goes in as an entry", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.76), n(2, 1.315, 103.765), w(9, [1, 2], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.entries).toEqual([]);
  });
});

describe("networkFromOverpass turn restrictions", () => {
  it("bans the only candidate turn even when its angle does not look like the named turn", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.312, 103.765), n(2, 1.315, 103.765), n(3, 1.318, 103.766),
      w(10, [1, 2], { highway: "primary", oneway: "yes" }), w(11, [2, 3], { highway: "primary", oneway: "yes" }),
      noTurn("no_right_turn", 10, 2, 11),
    ] }, box);
    expect(net.bannedTurns).toEqual([{ from: link(net, "1", "2").id, to: link(net, "2", "3").id }]);
  });

  it("picks the approach by the turn's direction when the from road runs through the via node", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.312, 103.765), n(2, 1.315, 103.765), n(3, 1.318, 103.765), n(4, 1.315, 103.768),
      w(10, [1, 2, 3], { highway: "primary" }), w(11, [2, 4], { highway: "primary", oneway: "yes" }),
      noTurn("no_right_turn", 10, 2, 11),
    ] }, box);
    expect(net.bannedTurns).toEqual([{ from: link(net, "1", "2").id, to: link(net, "2", "4").id }]);
  });
});

describe("networkFromOverpass loops", () => {
  it("keeps a roundabout joined to one road, split in the middle", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.765), n(2, 1.3153, 103.7653), n(3, 1.3156, 103.765), n(4, 1.3153, 103.7647), n(5, 1.312, 103.765),
      w(10, [1, 2, 3, 4, 1], { highway: "tertiary", junction: "roundabout" }), w(11, [5, 1], { highway: "tertiary" }),
    ] }, box);
    expect(linksBetween(net, "1", "3")).toHaveLength(1);
    expect(linksBetween(net, "3", "1")).toHaveLength(1);
    expect(net.links.filter((l) => l.osmWayId === 10)).toHaveLength(2);
  });

  it("routes through a roundabout with two junctions in both directions", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.765), n(2, 1.3153, 103.7653), n(3, 1.3156, 103.765), n(4, 1.3153, 103.7647),
      n(5, 1.312, 103.765), n(6, 1.319, 103.765),
      w(10, [1, 2, 3, 4, 1], { highway: "tertiary", junction: "roundabout" }),
      w(11, [5, 1], { highway: "tertiary" }), w(12, [3, 6], { highway: "tertiary" }),
    ] }, box);
    const result = assign(net, [{ from: "5", to: "6", vph: 100 }, { from: "6", to: "5", vph: 100 }]);
    expect(result.unroutable).toEqual([]);
  });
});

describe("networkFromOverpass signals on a folded way", () => {
  it("measures the 30 m along the way, not in a straight line", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.765), n(2, 1.3159, 103.765), n(3, 1.3152, 103.7651, { highway: "traffic_signals" }), n(4, 1.3152, 103.7655),
      w(10, [1, 2, 3, 4], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.nodes.some((x) => x.signalised)).toBe(false);
  });
});

describe("networkFromOverpass with roads split at the box edge", () => {
  it("makes the edge node an entry when the outside part is a separate way", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.755), n(2, 1.315, 103.76), n(3, 1.315, 103.765),
      w(9, [1, 2], { highway: "primary", oneway: "yes" }), w(10, [2, 3], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.entries).toEqual(["2"]);
    expect(net.exits).toEqual([]);
  });

  it("makes the edge node an exit when the outside part is a separate way", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.765), n(2, 1.315, 103.77), n(3, 1.315, 103.775),
      w(9, [1, 2], { highway: "primary", oneway: "yes" }), w(10, [2, 3], { highway: "primary", oneway: "yes" }),
    ] }, box);
    expect(net.exits).toEqual(["2"]);
    expect(net.entries).toEqual([]);
  });
});

describe("networkFromOverpass with nodes at the same spot", () => {
  it("joins them, so a side road on either id is reachable from the through road", () => {
    // The through road uses node 2, the side road node 3, both at the same place.
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.762), n(2, 1.315, 103.765), n(3, 1.315, 103.765), n(4, 1.315, 103.768), n(5, 1.318, 103.765),
      w(9, [1, 2, 3, 4], { highway: "primary", oneway: "yes" }), w(10, [3, 5], { highway: "primary", oneway: "yes" }),
    ] }, box);
    const result = assign(net, [{ from: "1", to: "5", vph: 100 }]);
    expect(result.unroutable).toEqual([]);
    expect(result.linkFlows[link(net, "2", "5").id]).toBeCloseTo(100, 6);
  });
});

describe("networkFromOverpass with a bridge", () => {
  it("does not join a bridge to the road below where their nodes share coordinates", () => {
    const net = networkFromOverpass({ elements: [
      n(1, 1.315, 103.762), n(2, 1.315, 103.765), n(3, 1.315, 103.768),
      n(4, 1.312, 103.765), n(5, 1.315, 103.765), n(6, 1.318, 103.765),
      w(9, [1, 2, 3], { highway: "primary", oneway: "yes", bridge: "yes", layer: "1" }),
      w(10, [4, 5, 6], { highway: "primary", oneway: "yes" }),
    ] }, box);
    const result = assign(net, [{ from: "1", to: "6", vph: 100 }]);
    expect(result.unroutable).toEqual([{ from: "1", to: "6", vph: 100 }]);
  });
});
