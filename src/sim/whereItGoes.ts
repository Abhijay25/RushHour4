import type { AssignResult } from "./assign";
import type { Demand, LinkId, Network, NodeId } from "./network";

export type LinkUse = { from: NodeId; to: NodeId; vph: number; share: number };

// The trip pairs whose equilibrium paths use a link: how many vehicles per hour of each pair
// cross it, and their share of its flow. Busiest pair first.
// `result` must come from assign(net, demand); its path shares carry the answer.
export function selectLink(net: Network, demand: Demand, result: AssignResult, linkId: LinkId): LinkUse[] {
  if (!net.links.some((l) => l.id === linkId)) return [];
  const uses: { from: NodeId; to: NodeId; vph: number }[] = [];
  for (const od of result.odPaths) {
    const share = od.paths.reduce((sum, p) => (p.links.includes(linkId) ? sum + p.share : sum), 0);
    if (share > 0) uses.push({ from: od.from, to: od.to, vph: od.vph * share });
  }
  const total = uses.reduce((sum, u) => sum + u.vph, 0);
  if (!(total > 0)) return [];
  return uses.map((u) => ({ ...u, share: u.vph / total })).sort((a, b) => b.vph - a.vph);
}
