export type NodeId = string;
export type LinkId = string;
export type RoadNode = { id: NodeId; lat: number; lng: number; signalised?: boolean };
export type Link = {
  id: LinkId; from: NodeId; to: NodeId;
  lengthM: number; lanes: number; freeSpeedKmh: number;
  capacityPerLaneVph: number;   // before green share
  greenShare?: number;          // 0.1-0.8 at a signalised approach; capacity x greenShare
  name?: string; osmWayId?: number; geometry?: [number, number][]; // [lng, lat]
};
export type Turn = { from: LinkId; to: LinkId };        // allowed movements at a node; if a node has none listed, all are allowed except U-turns
export type Network = { nodes: RoadNode[]; links: Link[]; bannedTurns: Turn[]; entries: NodeId[]; exits: NodeId[] };
export type Demand = { from: NodeId; to: NodeId; vph: number }[];

export function capacityVph(link: Link): number {
  return link.lanes * link.capacityPerLaneVph * (link.greenShare ?? 1);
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
