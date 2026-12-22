import '@xyflow/react/dist/style.css';
import './canvas.css';
import type { JourneyGraph } from '@commerce/contracts';
import {
  Background,
  BackgroundVariant,
  MarkerType,
  Position,
  ReactFlow,
  type Connection,
  type NodeChangeset,
  type OnConnectEnd,
} from '@xyflow/react';
import { useState } from 'react';
import { useT } from '../../../../shared/i18n';
import { canvasMessages as c } from '../../lib/canvas-messages';
import { editorMessages as m } from '../../lib/editor-messages';
import { cardHeight, CARD_WIDTH, portOffset, type Point, type Positions } from '../../lib/geometry';
import { canConnect, shownPorts, targetOf } from '../../lib/graph';
import { CanvasContext, type CanvasActions } from './context';
import { OverviewMap } from './overview-map';
import { StepLine, type StepEdge } from './step-edge';
import { StepCard, type StepNode, type StepNodeData } from './step-node';
import { FIT_VIEW, ViewControls } from './view-controls';

// FE-71: identity-sensitive configuration of React Flow lives at module scope.
const NODE_TYPES = { step: StepCard };
const EDGE_TYPES = { step: StepLine };
const ZOOM_KEYS = ['Meta', 'Control'];
// The library's own credit link means nothing to a merchant (MIT licence: it may be hidden).
const PRO_OPTIONS = { hideAttribution: true };

type Props = CanvasActions & {
  graph: JourneyGraph;
  positions: Positions;
  /** What each card says, by step id. */
  cards: ReadonlyMap<string, Omit<StepNodeData, 'ports'> & { portLabels: (string | null)[] }>;
  selected: string | null;
  /** Cards can be dragged and moved with the arrow keys. */
  movable: boolean;
  onSelect: (id: string | null) => void;
  onConnect: (from: string, port: string, to: string) => void;
  onMove: (positions: Positions) => void;
};

/** The automation as cards and lines (design README §6), drawn with React Flow. */
export function Canvas(props: Props) {
  const t = useT();
  const { graph, positions, selected, movable, readOnly, highlight, onInsert } = props;
  // Where cards are while they are being dragged; kept only until they are let go.
  const [dragged, setDragged] = useState<Positions>(new Map());
  const at = (id: string): Point => dragged.get(id) ?? positions.get(id) ?? { x: 0, y: 0 };

  const nodes: StepNode[] = graph.nodes.flatMap((node) => {
    const card = props.cards.get(node.id);
    if (!card) return [];
    const { portLabels, ...data } = card;
    const ports = shownPorts(graph, node);
    const height = cardHeight(graph, node);
    const name =
      data.number === null ? data.label : `${t(m.step, { number: data.number })}: ${data.label}`;
    return [
      {
        id: node.id,
        type: 'step' as const,
        position: at(node.id),
        width: CARD_WIDTH,
        height,
        selected: node.id === selected,
        ariaRole: 'button' as const,
        ariaLabel: name,
        // The library's "node" and "edge" are not words for the merchant (F19 §8.20).
        domAttributes: {
          'aria-pressed': node.id === selected,
          'aria-roledescription': undefined,
        },
        handles: [
          ...(node.type === 'trigger'
            ? []
            : [
                {
                  type: 'target' as const,
                  position: Position.Top,
                  x: CARD_WIDTH / 2 - 4,
                  y: -4,
                  width: 8,
                  height: 8,
                },
              ]),
          ...ports.map((port, index) => ({
            type: 'source' as const,
            id: port,
            position: Position.Bottom,
            x: portOffset(index, ports.length) - 4,
            y: height - 4,
            width: 8,
            height: 8,
          })),
        ],
        data: {
          ...data,
          ports: ports.map((port, index) => ({
            port,
            label: portLabels[index] ?? null,
            open: targetOf(graph, node.id, port) === undefined,
          })),
        },
      },
    ];
  });

  const edges: StepEdge[] = graph.nodes.flatMap((node) =>
    shownPorts(graph, node).flatMap((port) => {
      const to = targetOf(graph, node.id, port);
      if (!to) return [];
      const active = node.id === selected || to === selected;
      return [
        {
          id: `${node.id}:${port}>${to}`,
          type: 'step' as const,
          source: node.id,
          sourceHandle: port,
          target: to,
          zIndex: active ? 1 : 0,
          markerEnd: {
            type: MarkerType.ArrowClosed,
            color: active ? 'var(--accent)' : 'var(--border-strong)',
            width: 16,
            height: 16,
          },
          // Lines say nothing by themselves: the cards and the panel say what comes next.
          domAttributes: {
            'aria-hidden': true,
            'aria-label': undefined,
            'aria-roledescription': undefined,
          },
          data: { from: node.id, port, active },
        },
      ];
    }),
  );

  const onNodesChange = (changes: NodeChangeset<StepNode>) => {
    let moving = dragged;
    let dropped = false;
    let chosen: string | null | undefined;
    for (const change of changes) {
      if (change.type === 'position') {
        if (change.position) moving = new Map(moving).set(change.id, change.position);
        if (!change.dragging) dropped = true;
      }
      if (change.type === 'select') {
        if (change.selected) chosen = change.id;
        else if (change.id === selected && chosen === undefined) chosen = null;
      }
    }
    if (chosen !== undefined) props.onSelect(chosen);
    if (dropped && moving.size > 0) {
      const moved = [...moving].some(([id, point]) => {
        const before = positions.get(id);
        return (
          !before ||
          Math.round(before.x) !== Math.round(point.x) ||
          Math.round(before.y) !== Math.round(point.y)
        );
      });
      if (moved) props.onMove(new Map([...positions, ...moving]));
      setDragged(new Map());
    } else if (moving !== dragged) {
      setDragged(moving);
    }
  };

  const onConnect = (connection: Connection) => {
    props.onConnect(connection.source, connection.sourceHandle ?? 'next', connection.target);
  };
  // A line let go anywhere on a card connects to it, not only on its dot.
  const onConnectEnd: OnConnectEnd = (event, state) => {
    if (state.isValid || state.fromHandle?.type !== 'source') return;
    const point = 'changedTouches' in event ? event.changedTouches[0] : event;
    if (!point) return;
    const card = document
      .elementFromPoint(point.clientX, point.clientY)
      ?.closest('.react-flow__node');
    const to = card?.getAttribute('data-id');
    if (to) props.onConnect(state.fromHandle.nodeId, state.fromHandle.id ?? 'next', to);
  };

  return (
    <CanvasContext.Provider value={{ readOnly, highlight, onInsert }}>
      <ReactFlow<StepNode, StepEdge>
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        edgeTypes={EDGE_TYPES}
        proOptions={PRO_OPTIONS}
        onNodesChange={onNodesChange}
        onConnect={onConnect}
        onConnectEnd={onConnectEnd}
        onPaneClick={() => {
          props.onSelect(null);
        }}
        onNodeClick={(_event, node) => {
          props.onSelect(node.id);
        }}
        isValidConnection={(connection) => canConnect(graph, connection.source, connection.target)}
        nodesDraggable={movable}
        nodesConnectable={!readOnly}
        edgesFocusable={false}
        deleteKeyCode={null}
        selectionKeyCode={null}
        multiSelectionKeyCode={null}
        nodeDragThreshold={3}
        connectionRadius={28}
        fitView
        fitViewOptions={FIT_VIEW}
        minZoom={0.25}
        maxZoom={2}
        panOnScroll
        zoomOnScroll={false}
        zoomActivationKeyCode={ZOOM_KEYS}
        ariaLabelConfig={{
          'node.a11yDescription.default': t(movable ? c.cardHelp : c.cardHelpLocked),
          'node.a11yDescription.keyboardDisabled': t(c.cardHelpLocked),
          'node.a11yDescription.ariaLiveMessage': () => t(c.cardMoved),
          'handle.ariaLabel': t(c.connectionPoint),
          'minimap.ariaLabel': t(c.minimap),
          'edge.a11yDescription.default': '',
        }}
      >
        <Background variant={BackgroundVariant.Dots} gap={20} size={1.2} />
        <OverviewMap />
        <ViewControls />
      </ReactFlow>
    </CanvasContext.Provider>
  );
}
