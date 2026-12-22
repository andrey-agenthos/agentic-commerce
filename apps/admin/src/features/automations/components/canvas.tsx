import {
  describeNode,
  AudienceNodeSchema,
  STEP_TEXTS,
  TRIGGER_TEXTS,
  SETTING_TEXTS,
  type ConditionGroup,
  type Duration,
  type JourneyGraph,
  type JourneyNode,
} from '@commerce/contracts';
import { Clock, GitFork, Mail, Plus, Ticket, Zap } from 'lucide-react';
import type { ReactNode } from 'react';
import { blanks } from '../../audiences';
import { useT } from '../../../shared/i18n';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../shared/ui';
import { editorMessages as m } from '../lib/editor-messages';
import { shownPorts, stepNumbers, STEP_TYPES, targetOf, type StepType } from '../lib/graph';

const ICONS = {
  send_email: Mail,
  delay: Clock,
  condition: GitFork,
  issue_coupon: Ticket,
} as const;

export type CanvasNames = {
  email: (templateId: string) => string | undefined;
  discount: (voucherId: string) => string | undefined;
};

type Props = {
  graph: JourneyGraph;
  startsWhen: keyof typeof TRIGGER_TEXTS | null;
  names: CanvasNames;
  selected: string | null;
  /** Worst problem per step. */
  marks: ReadonlyMap<string, 'error' | 'warning'>;
  readOnly: boolean;
  onSelect: (id: string) => void;
  onInsert: (from: string, port: string, type: StepType) => void;
};

/**
 * The automation read top to bottom (`spec/design/admin-ui` §6): step cards, a "+" on every line,
 * and branches side by side. A step two paths lead to is drawn once.
 */
export function Canvas(props: Props) {
  const t = useT();
  const { graph } = props;
  const numbers = stepNumbers(graph);
  const drawn = new Set<string>();
  const start = graph.nodes.find((node) => node.type === 'trigger');

  const summary = (node: JourneyNode): ReactNode => {
    switch (node.type) {
      case 'send_email': {
        const id = node.config['template_id'];
        return typeof id === 'string' ? (props.names.email(id) ?? id) : t(m.chooseEmail);
      }
      case 'delay': {
        const duration = node.config['duration'] as Duration | undefined;
        return duration ? t(m.waitFor[duration.unit], { count: duration.amount }) : null;
      }
      case 'issue_coupon': {
        const id = node.config['voucher_id'];
        if (typeof id !== 'string') return t(m.chooseDiscount);
        const days = Number(node.config['validity_days'] ?? 0);
        return `${props.names.discount(id) ?? ''} · ${t(m.validFor, { days })}`;
      }
      case 'condition': {
        const group = node.config['conditions'] as ConditionGroup | undefined;
        if (!group) return t(m.addRules);
        return group.conditions.map((stored) => {
          const parsed = AudienceNodeSchema.safeParse(stored);
          const found = parsed.success ? describeNode(parsed.data, 'check') : null;
          return (
            <span key={JSON.stringify(stored)} className="block">
              {found
                ? t(found.phrase.message, { ...blanks(found.phrase.slots), ...shown(found.values) })
                : t(m.customRule)}
            </span>
          );
        });
      }
      default:
        return null;
    }
  };

  const insert = (from: string, port: string) =>
    props.readOnly ? (
      <span aria-hidden="true" className="bg-border-strong block h-5 w-px" />
    ) : (
      <span className="flex flex-col items-center">
        <span aria-hidden="true" className="bg-border-strong block h-2 w-px" />
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button size="icon" className="size-6! rounded-full" aria-label={t(m.addStep)}>
              <Plus aria-hidden="true" className="size-3.5" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            {STEP_TYPES.map((type) => (
              <DropdownMenuItem
                key={type}
                onSelect={() => {
                  props.onInsert(from, port, type);
                }}
              >
                {t(STEP_TEXTS[type])}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
        <span aria-hidden="true" className="bg-border-strong block h-2 w-px" />
      </span>
    );

  const branchLabel = (node: JourneyNode, port: string) => {
    if (node.type === 'condition') return t(port === 'true' ? m.port.true : m.port.false);
    if (node.type === 'issue_coupon') return t(port === 'next' ? m.port.next : m.port.limited);
    return t(port === 'next' ? m.port.sent : m.port.not_sent);
  };

  const after = (node: JourneyNode): ReactNode => {
    const ports = shownPorts(graph, node);
    const path = (port: string): ReactNode => {
      const next = targetOf(graph, node.id, port);
      const nextNode = graph.nodes.find((candidate) => candidate.id === next);
      return (
        <>
          {insert(node.id, port)}
          {nextNode ? (
            step(nextNode)
          ) : (
            <span className="text-muted-fg text-xs">
              {t(node.type === 'issue_coupon' && port === 'limited' ? m.sameSteps : m.ends)}
            </span>
          )}
        </>
      );
    };
    if (ports.length === 1) return path(ports[0] as string);
    return (
      <div className="flex flex-col items-center gap-4 pt-2 sm:flex-row sm:items-start">
        {ports.map((port) => (
          <div key={port} className="flex flex-col items-center sm:min-w-56">
            <span className="border-border bg-panel rounded-full border px-2 py-0.5 text-xs">
              {branchLabel(node, port)}
            </span>
            {path(port)}
          </div>
        ))}
      </div>
    );
  };

  const step = (node: JourneyNode): ReactNode => {
    const number = numbers.get(node.id) ?? 0;
    if (drawn.has(node.id)) {
      return <span className="text-muted-fg text-xs">{t(m.continuesAt, { number })}</span>;
    }
    drawn.add(node.id);
    const Icon = (ICONS as Partial<Record<string, typeof Mail>>)[node.type] ?? Zap;
    const mark = props.marks.get(node.id);
    const label = node.type in STEP_TEXTS ? t(STEP_TEXTS[node.type as StepType]) : node.type;
    return (
      <>
        <Button
          variant="secondary"
          aria-label={`${t(m.step, { number })}: ${label}`}
          aria-pressed={props.selected === node.id}
          className={cn(
            'bg-panel h-auto! w-60 items-start justify-start gap-2 p-2.5! text-left whitespace-normal!',
            mark === 'error' && 'border-bad-dot!',
            props.selected === node.id && 'glow-selected border-accent!',
          )}
          onClick={() => {
            props.onSelect(node.id);
          }}
        >
          <span className="bg-subtle flex size-7 shrink-0 items-center justify-center rounded-md">
            <Icon aria-hidden="true" className="size-4" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col">
            <span className="flex items-center gap-1.5">
              <span className="text-muted-fg num text-xs">{number}</span>
              <span className="font-medium">{label}</span>
              {mark ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    'ml-auto size-2 rounded-full',
                    mark === 'error' ? 'bg-bad-dot' : 'bg-warn-dot',
                  )}
                />
              ) : null}
            </span>
            <span className="text-muted-fg text-xs font-normal">{summary(node)}</span>
          </span>
        </Button>
        {after(node)}
      </>
    );
  };

  if (!start) return null;
  drawn.add(start.id);
  const tree = after(start);
  return (
    <div
      role="group"
      aria-label={t(m.canvas)}
      className="min-h-full overflow-auto bg-[radial-gradient(var(--color-border-strong)_1px,transparent_1px)] bg-size-[20px_20px] p-3 sm:p-6"
    >
      <div className="mx-auto flex w-max min-w-full flex-col items-center">
        <div className="bg-inverse-bg text-inverse-fg flex w-60 flex-col rounded-md p-2.5 text-sm">
          <span className="text-xs opacity-70">{t(SETTING_TEXTS.starts_when)}</span>
          <span className="font-medium">
            {props.startsWhen ? t(TRIGGER_TEXTS[props.startsWhen]) : null}
          </span>
        </div>
        {tree}
      </div>
    </div>
  );
}

/** Slot values as they read in a sentence; ids (a product, a group) stay as dots. */
function shown(values: Readonly<Record<string, unknown>>): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [name, value] of Object.entries(values)) {
    if (typeof value === 'number') {
      out[name] = value;
      out[`${name}_count`] = value;
    } else if (value && typeof value === 'object' && 'amount' in value) {
      const money = value as { amount: string; currency: string };
      out[name] = `${money.amount} ${money.currency}`;
    }
  }
  return out;
}
