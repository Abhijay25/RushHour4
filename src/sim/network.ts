export type NodeId = string;
export type LinkId = string;
export type RoadNode = { id: NodeId; lat: number; lng: number; signalised?: boolean };
export type Link = {
  id: LinkId; from: NodeId; to: NodeId;
  lengthM: number; lanes: number; freeSpeedKmh: number;
  capacityPerLaneVph: number;   // before green share
  greenShare?: number;          // 0.1-0.8 at a signalised approach; capacity x greenShare
  roadType?: string;            // OSM highway value, such as "primary" or "motorway_link"
  name?: string; osmWayId?: number; geometry?: [number, number][]; // [lng, lat]
};
export type Turn = { from: LinkId; to: LinkId };        // allowed movements at a node; if a node has none listed, all are allowed except U-turns
export type Network = { nodes: RoadNode[]; links: Link[]; bannedTurns: Turn[]; entries: NodeId[]; exits: NodeId[] };
export type Demand = { from: NodeId; to: NodeId; vph: number }[];

export const DEFAULT_GREEN_SHARE = 0.45;

// An approach to a signalised junction with no green share of its own gets the default.
export function greenShareOf(link: Link, endsAtSignal: boolean): number {
  return link.greenShare ?? (endsAtSignal ? DEFAULT_GREEN_SHARE : 1);
}

export function capacityVph(link: Link, endsAtSignal = false): number {
  return link.lanes * link.capacityPerLaneVph * greenShareOf(link, endsAtSignal);
}

export function signalisedNodes(net: Network): Set<NodeId> {
  return new Set(net.nodes.filter((n) => n.signalised).map((n) => n.id));
}

export function freeTimeSec(link: Link): number {
  return link.lengthM / (link.freeSpeedKmh / 3.6);
}

export function isUTurn(a: Link, b: Link): boolean {
  return a.to === b.from && a.from === b.to;
}

export function turnKey(from: LinkId, to: LinkId): string {
  return `${from}>${to}`;
}
