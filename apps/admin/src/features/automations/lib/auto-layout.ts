import type { JourneyGraph } from '@commerce/contracts';
import ELK from 'elkjs/lib/elk.bundled.js';
import { cardHeight, CARD_WIDTH, portOffset, ROW_GAP, type Positions } from './geometry';
import { shownPorts, targetOf } from './graph';

const elk = new ELK();

/** Top to bottom with elkjs (spec 04): paths side by side, *Yes* left of *No*. */
export async function autoLayout(graph: JourneyGraph): Promise<Positions> {
  const shown = graph.nodes.map((node) => ({ node, ports: shownPorts(graph, node) }));
  const laid = await elk.layout({
    id: 'root',
    layoutOptions: {
      'elk.algorithm': 'layered',
      'elk.direction': 'DOWN',
      'elk.spacing.nodeNode': '48',
      'elk.layered.spacing.nodeNodeBetweenLayers': String(ROW_GAP),
      'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
      'elk.layered.nodePlacement.favorStraightEdges': 'true',
    },
    children: shown.map(({ node, ports }) => {
      const height = cardHeight(graph, node);
      return {
        id: node.id,
        width: CARD_WIDTH,
        height,
        layoutOptions: { 'elk.portConstraints': 'FIXED_POS' },
        ports: [
          { id: `${node.id}:in`, x: CARD_WIDTH / 2, y: 0, width: 0, height: 0 },
          ...ports.map((port, index) => ({
            id: `${node.id}:${port}`,
            x: portOffset(index, ports.length),
            y: height,
            width: 0,
            height: 0,
          })),
        ],
      };
    }),
    edges: shown.flatMap(({ node, ports }) =>
      ports.flatMap((port) => {
        const to = targetOf(graph, node.id, port);
        return to
          ? [
              {
                id: `${node.id}:${port}>${to}`,
                sources: [`${node.id}:${port}`],
                targets: [`${to}:in`],
              },
            ]
          : [];
      }),
    ),
  });
  return new Map(
    (laid.children ?? []).map((child) => [child.id, { x: child.x ?? 0, y: child.y ?? 0 }]),
  );
}

/** What the layout depends on: the steps and the lines, not what is inside a step. */
export const layoutSignature = (graph: JourneyGraph) =>
  JSON.stringify([
    graph.nodes.map((node) => [node.id, node.type, shownPorts(graph, node)]),
    graph.edges.map((edge) => [edge.from, edge.port, edge.to]),
  ]);
