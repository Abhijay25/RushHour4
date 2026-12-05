import { capacityVph, freeTimeSec, isUTurn, signalisedNodes, turnKey } from "./network";
import type { Demand, Link, LinkId, Network, NodeId } from "./network";

export type CostFn = (link: Link, flowVph: number) => number;

export type AssignOptions = {
  costFn?: CostFn; // seconds to cross the link at this flow; defaults to BPR
  maxIterations?: number;
  gapTolerance?: number;
};

export type OdPaths = {
  from: NodeId;
  to: NodeId;
  vph: number;
  paths: { links: LinkId[]; share: number }[];
};

export type AssignResult = {
  linkFlows: Record<LinkId, number>;
  linkTimesSec: Record<LinkId, number>;
  linkVc: Record<LinkId, number>;
  odTimesSec: { from: NodeId; to: NodeId; vph: number; timeSec: number }[];
  odPaths: OdPaths[];
  unroutable: { from: NodeId; to: NodeId; vph: number }[];
  totalVehHours: number;
  gap: number;
  iterations: number;
};

export function bprTimeSec(link: Link, flowVph: number, endsAtSignal = false): number {
  const capacity = capacityVph(link, endsAtSignal);
  const ratio = capacity > 0 ? flowVph / capacity : flowVph > 0 ? Infinity : 0;
  return freeTimeSec(link) * (1 + 0.15 * ratio ** 4);
}

type Trip = { from: NodeId; to: NodeId; vph: number; paths: Map<string, { links: number[]; weight: number }> };

export function assign(net: Network, demand: Demand, opts: AssignOptions = {}): AssignResult {
  const signals = signalisedNodes(net);
  const costFn: CostFn = opts.costFn ?? ((l, flow) => bprTimeSec(l, flow, signals.has(l.to)));
  const maxIterations = opts.maxIterations ?? 200;
  const tolerance = opts.gapTolerance ?? 0.005;
  const graph = buildGraph(net);
  const links = net.links;
  const n = links.length;

  const trips: Trip[] = [];
  const unroutable: AssignResult["unroutable"] = [];
  const freeTimes = links.map((l) => costFn(l, 0));
  const firstPaths = shortestPaths(graph, demand, freeTimes);
  demand.forEach((d, i) => {
    if (d.from === d.to || !(d.vph > 0)) return;
    if (!firstPaths[i]) unroutable.push({ from: d.from, to: d.to, vph: d.vph });
    else trips.push({ from: d.from, to: d.to, vph: d.vph, paths: new Map() });
  });
  const tripDemand: Demand = trips.map(({ from, to, vph }) => ({ from, to, vph }));

  let flows = new Array<number>(n).fill(0);
  let times = freeTimes;
  let gap = trips.length === 0 ? 0 : Infinity;
  let iterations = 0;
  let first = true;

  while (trips.length > 0) {
    const paths = shortestPaths(graph, tripDemand, times) as number[][];
    const target = new Array<number>(n).fill(0);
    let shortestTotal = 0;
    trips.forEach((trip, i) => {
      for (const li of paths[i]) {
        target[li] += trip.vph;
        shortestTotal += trip.vph * times[li];
      }
    });

    if (first) {
      first = false;
      flows = target;
      trips.forEach((trip, i) => addPath(trip, paths[i], 1));
      times = links.map((l, i) => costFn(l, flows[i]));
      continue;
    }

    const total = flows.reduce((sum, f, i) => sum + f * times[i], 0);
    gap = total > 0 ? (total - shortestTotal) / total : 0;
    iterations++;
    if (gap < tolerance || iterations >= maxIterations) break;

    const step = lineSearch(links, flows, target, costFn);
    if (step <= 0) break;
    flows = flows.map((f, i) => f + step * (target[i] - f));
    trips.forEach((trip, i) => addPath(trip, paths[i], step));
    times = links.map((l, i) => costFn(l, flows[i]));
  }

  const linkFlows: Record<LinkId, number> = {};
  const linkTimesSec: Record<LinkId, number> = {};
  const linkVc: Record<LinkId, number> = {};
  let vehSec = 0;
  links.forEach((l, i) => {
    linkFlows[l.id] = flows[i];
    linkTimesSec[l.id] = times[i];
    const capacity = capacityVph(l, signals.has(l.to));
    linkVc[l.id] = capacity > 0 ? flows[i] / capacity : flows[i] > 0 ? Infinity : 0;
    vehSec += flows[i] * times[i];
  });

  const odTimesSec: AssignResult["odTimesSec"] = [];
  const odPaths: OdPaths[] = [];
  for (const trip of trips) {
    let timeSec = 0;
    const tripPaths: OdPaths["paths"] = [];
    for (const p of trip.paths.values()) {
      if (p.weight <= 0) continue;
      timeSec += p.weight * p.links.reduce((sum, li) => sum + times[li], 0);
      tripPaths.push({ links: p.links.map((li) => links[li].id), share: p.weight });
    }
    odTimesSec.push({ from: trip.from, to: trip.to, vph: trip.vph, timeSec });
    odPaths.push({ from: trip.from, to: trip.to, vph: trip.vph, paths: tripPaths });
  }

  return {
    linkFlows,
    linkTimesSec,
    linkVc,
    odTimesSec,
    odPaths,
    unroutable,
    totalVehHours: vehSec / 3600,
    gap,
    iterations,
  };
}

// Path shares follow the Frank-Wolfe update: old shares shrink by (1 - step), the new path gains step.
function addPath(trip: Trip, path: number[], step: number) {
  for (const p of trip.paths.values()) p.weight *= 1 - step;
  const key = path.join(",");
  const existing = trip.paths.get(key);
  if (existing) existing.weight += step;
  else trip.paths.set(key, { links: path, weight: step });
}

// Bisection on the derivative of the Beckmann objective along the search direction.
function lineSearch(links: Link[], flows: number[], target: number[], costFn: CostFn): number {
  const slope = (step: number) =>
    links.reduce((sum, l, i) => {
      const d = target[i] - flows[i];
      return d === 0 ? sum : sum + d * costFn(l, flows[i] + step * d);
    }, 0);
  if (slope(1) <= 0) return 1;
  if (slope(0) >= 0) return 0;
  let lo = 0;
  let hi = 1;
  for (let k = 0; k < 40; k++) {
    const mid = (lo + hi) / 2;
    if (slope(mid) > 0) hi = mid;
    else lo = mid;
  }
  return (lo + hi) / 2;
}

type Graph = {
  next: number[][]; // allowed link-to-link movements
  startLinks: Map<NodeId, number[]>;
  endsAt: Map<NodeId, number[]>;
};

function buildGraph(net: Network): Graph {
  const banned = new Set(net.bannedTurns.map((t) => turnKey(t.from, t.to)));
  const startLinks = new Map<NodeId, number[]>();
  const endsAt = new Map<NodeId, number[]>();
  net.links.forEach((l, i) => {
    startLinks.set(l.from, [...(startLinks.get(l.from) ?? []), i]);
    endsAt.set(l.to, [...(endsAt.get(l.to) ?? []), i]);
  });
  const next = net.links.map((a) =>
    (startLinks.get(a.to) ?? []).filter((bi) => {
      const b = net.links[bi];
      return !isUTurn(a, b) && !banned.has(turnKey(a.id, b.id));
    }),
  );
  return { next, startLinks, endsAt };
}

// Shortest path per demand row as link indices, or null when there is no route.
function shortestPaths(graph: Graph, demand: Demand, times: number[]): (number[] | null)[] {
  const result: (number[] | null)[] = new Array(demand.length).fill(null);
  const byOrigin = new Map<NodeId, number[]>();
  demand.forEach((d, i) => byOrigin.set(d.from, [...(byOrigin.get(d.from) ?? []), i]));

  for (const [origin, rows] of byOrigin) {
    const { dist, prev } = dijkstra(graph, origin, times);
    for (const row of rows) {
      let best = -1;
      for (const li of graph.endsAt.get(demand[row].to) ?? []) {
        if (dist[li] < Infinity && (best < 0 || dist[li] < dist[best])) best = li;
      }
      if (best < 0) continue;
      const path: number[] = [];
      for (let li = best; li >= 0; li = prev[li]) path.push(li);
      result[row] = path.reverse();
    }
  }
  return result;
}

function dijkstra(graph: Graph, origin: NodeId, times: number[]) {
  const dist = new Array<number>(times.length).fill(Infinity);
  const prev = new Array<number>(times.length).fill(-1);
  const heap = new MinHeap();
  for (const li of graph.startLinks.get(origin) ?? []) {
    if (times[li] < dist[li]) {
      dist[li] = times[li];
      heap.push(li, dist[li]);
    }
  }
  while (heap.size > 0) {
    const [li, d] = heap.pop();
    if (d > dist[li]) continue;
    for (const ni of graph.next[li]) {
      const nd = d + times[ni];
      if (nd < dist[ni]) {
        dist[ni] = nd;
        prev[ni] = li;
        heap.push(ni, nd);
      }
    }
  }
  return { dist, prev };
}

class MinHeap {
  private items: number[] = [];
  private keys: number[] = [];

  get size() {
    return this.items.length;
  }

  push(item: number, key: number) {
    this.items.push(item);
    this.keys.push(key);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = (i - 1) >> 1;
      if (this.keys[parent] <= this.keys[i]) break;
      this.swap(i, parent);
      i = parent;
    }
  }

  pop(): [number, number] {
    const top: [number, number] = [this.items[0], this.keys[0]];
    const lastItem = this.items.pop()!;
    const lastKey = this.keys.pop()!;
    if (this.items.length > 0) {
      this.items[0] = lastItem;
      this.keys[0] = lastKey;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < this.items.length && this.keys[l] < this.keys[m]) m = l;
        if (r < this.items.length && this.keys[r] < this.keys[m]) m = r;
        if (m === i) break;
        this.swap(i, m);
        i = m;
      }
    }
    return top;
  }

  private swap(a: number, b: number) {
    [this.items[a], this.items[b]] = [this.items[b], this.items[a]];
    [this.keys[a], this.keys[b]] = [this.keys[b], this.keys[a]];
  }
}
