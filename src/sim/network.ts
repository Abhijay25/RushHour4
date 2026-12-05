export type NodeId = string;
export type LinkId = string;
export type RoadNode = { id: NodeId; lat: number; lng: number; signalised?: boolean };
export type Link = {
  id: LinkId; from: NodeId; to: NodeId;
  lengthM: number; lanes: number; freeSpeedKmh: number;
  capacityPerLaneVph: number;
  greenShare?: number;
  name?: string; osmWayId?: number; geometry?: [number, number][]; // [lng, lat]
};
export type Turn = { from: LinkId; to: LinkId };
export type Network = { nodes: RoadNode[]; links: Link[]; bannedTurns: Turn[]; entries: NodeId[]; exits: NodeId[] };
export type Demand = { from: NodeId; to: NodeId; vph: number }[];
