import type { JourneyGraph } from '@commerce/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { autoLayout, layoutSignature } from '../lib/auto-layout';

/**
 * The automatic layout of a graph. elkjs answers later, so while it works the diagram stays as it
 * was: `graph` is the one the positions belong to.
 */
export function useAutoLayout(graph: JourneyGraph) {
  const signature = layoutSignature(graph);
  // The signature is all the layout depends on; the rest of the graph is what is inside a step.
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- see above
  const { data } = useQuery({
    queryKey: ['journey-auto-layout', signature],
    queryFn: async () => ({ graph, signature, positions: await autoLayout(graph) }),
    staleTime: Infinity,
    placeholderData: keepPreviousData,
  });
  if (!data) return null;
  return { graph: data.signature === signature ? graph : data.graph, positions: data.positions };
}
