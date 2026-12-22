import type { JourneyGraph, JourneyNode } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Select } from '../../../shared/ui';
import { canvasMessages as c } from '../lib/canvas-messages';
import { editorMessages as m } from '../lib/editor-messages';
import { canConnect, shownPorts, stepNumbers, targetOf } from '../lib/graph';
import { portLabel, stepLabel } from '../lib/step-texts';

type Props = {
  graph: JourneyGraph;
  node: JourneyNode;
  disabled: boolean;
  onConnect: (port: string, to: string | null) => void;
};

/** Which step comes next on each path: what dragging from a dot does, for keys and clicks. */
export function StepOutputs({ graph, node, disabled, onConnect }: Props) {
  const t = useT();
  const numbers = stepNumbers(graph);
  const ports = shownPorts(graph, node);
  return (
    <div className="border-border flex flex-col gap-3 border-t pt-4">
      {ports.map((port) => {
        const label =
          ports.length === 1 ? t(c.then) : t(c.thenOn, { path: portLabel(t, node, port) });
        const current = targetOf(graph, node.id, port) ?? '';
        const options = graph.nodes
          .filter((other) => other.id === current || canConnect(graph, node.id, other.id))
          .sort((a, b) => (numbers.get(a.id) ?? 0) - (numbers.get(b.id) ?? 0))
          .map((other) => ({
            value: other.id,
            label: t(c.stepOption, {
              number: numbers.get(other.id) ?? 0,
              name: stepLabel(t, other.type),
            }),
          }));
        return (
          <div key={port} className="flex flex-col gap-1">
            <span>{label}</span>
            <Select
              aria-label={label}
              disabled={disabled}
              value={current}
              onValueChange={(value) => {
                onConnect(port, value === '' ? null : value);
              }}
              options={[
                { value: '', label: t(port === 'limited' ? m.sameSteps : m.ends) },
                ...options,
              ]}
            />
          </div>
        );
      })}
    </div>
  );
}
