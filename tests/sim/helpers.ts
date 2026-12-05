import type { Link, Network, NodeId, RoadNode } from "../../src/sim/network";

export function node(id: NodeId, lat = 1.3, lng = 103.8, signalised?: boolean): RoadNode {
  return signalised === undefined ? { id, lat, lng } : { id, lat, lng, signalised };
}

export function link(id: string, from: NodeId, to: NodeId, extra: Partial<Link> = {}): Link {
  return {
    id,
    from,
    to,
    lengthM: 1000,
    lanes: 1,
    freeSpeedKmh: 36,
    capacityPerLaneVph: 1000,
    ...extra,
  };
}

export function network(links: Link[], extra: Partial<Network> = {}): Network {
  const ids = new Set<NodeId>();
  for (const l of links) {
    ids.add(l.from);
    ids.add(l.to);
  }
  return {
    nodes: [...ids].map((id) => node(id)),
    links,
    bannedTurns: [],
    entries: [],
    exits: [],
    ...extra,
  };
}

// A square grid of size x size nodes, one link each way between neighbours.
export function grid(size: number): Network {
  const links: Link[] = [];
  const nodes: RoadNode[] = [];
  const id = (r: number, c: number) => `n${r}_${c}`;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      nodes.push(node(id(r, c), 1.3 + r * 0.002, 103.8 + c * 0.002));
      const pairs: [number, number][] = [];
      if (c + 1 < size) pairs.push([r, c + 1]);
      if (r + 1 < size) pairs.push([r + 1, c]);
      for (const [r2, c2] of pairs) {
        const a = id(r, c);
        const b = id(r2, c2);
        links.push(link(`${a}-${b}`, a, b, { lengthM: 200, lanes: 2, freeSpeedKmh: 50, capacityPerLaneVph: 900 }));
        links.push(link(`${b}-${a}`, b, a, { lengthM: 200, lanes: 2, freeSpeedKmh: 50, capacityPerLaneVph: 900 }));
      }
    }
  }
  const edge: NodeId[] = [];
  for (let i = 0; i < size; i++) {
    edge.push(id(0, i), id(size - 1, i));
    if (i > 0 && i < size - 1) edge.push(id(i, 0), id(i, size - 1));
  }
  return { nodes, links, bannedTurns: [], entries: edge, exits: edge };
}
