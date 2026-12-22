import type { Translate } from '../../../shared/i18n';
import {
  AudienceNodeSchema,
  describeNode,
  STEP_TEXTS,
  TRIGGER_TEXTS,
  type ConditionGroup,
  type Duration,
  type JourneyGraph,
  type JourneyNode,
} from '@commerce/contracts';
import { blanks } from '../../audiences';
import { editorMessages as m } from './editor-messages';
import { shownPorts, stepNumbers, type StepType } from './graph';

export type CanvasNames = {
  email: (templateId: string) => string | undefined;
  discount: (voucherId: string) => string | undefined;
};

export type CardText = {
  type: string;
  number: number | null;
  label: string;
  summary: string;
  portLabels: (string | null)[];
  mark: 'error' | 'warning' | undefined;
};

const SEPARATOR = ' · ';

export const stepLabel = (t: Translate, type: string) =>
  type in STEP_TEXTS ? t(STEP_TEXTS[type as StepType]) : type;

export function portLabel(t: Translate, node: JourneyNode, port: string) {
  if (node.type === 'condition') return t(port === 'true' ? m.port.true : m.port.false);
  if (node.type === 'issue_coupon') return t(port === 'next' ? m.port.next : m.port.limited);
  return t(port === 'next' ? m.port.sent : m.port.not_sent);
}

/** The one line under a step's name; the whole of it is in the step's panel. */
function summary(t: Translate, node: JourneyNode, names: CanvasNames): string {
  switch (node.type) {
    case 'send_email': {
      const id = node.config['template_id'];
      return typeof id === 'string' ? (names.email(id) ?? id) : t(m.chooseEmail);
    }
    case 'delay': {
      const duration = node.config['duration'] as Duration | undefined;
      return duration ? t(m.waitFor[duration.unit], { count: duration.amount }) : '';
    }
    case 'issue_coupon': {
      const id = node.config['voucher_id'];
      if (typeof id !== 'string') return t(m.chooseDiscount);
      const days = Number(node.config['validity_days'] ?? 0);
      return [names.discount(id) ?? '', t(m.validFor, { days })].filter(Boolean).join(SEPARATOR);
    }
    case 'condition': {
      const group = node.config['conditions'] as ConditionGroup | undefined;
      if (!group) return t(m.addRules);
      return group.conditions
        .map((stored) => {
          const parsed = AudienceNodeSchema.safeParse(stored);
          const found = parsed.success ? describeNode(parsed.data, 'check') : null;
          return found
            ? t(found.phrase.message, { ...blanks(found.phrase.slots), ...shown(found.values) })
            : t(m.customRule);
        })
        .join(SEPARATOR);
    }
    default:
      return '';
  }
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

/** What every card says. */
export function cardTexts(
  t: Translate,
  graph: JourneyGraph,
  startsWhen: keyof typeof TRIGGER_TEXTS | null,
  names: CanvasNames,
  marks: ReadonlyMap<string, 'error' | 'warning'>,
): Map<string, CardText> {
  const numbers = stepNumbers(graph);
  return new Map(
    graph.nodes.map((node) => {
      const start = node.type === 'trigger';
      const ports = shownPorts(graph, node);
      return [
        node.id,
        {
          type: node.type,
          number: start ? null : (numbers.get(node.id) ?? 0),
          label: start ? (startsWhen ? t(TRIGGER_TEXTS[startsWhen]) : '') : stepLabel(t, node.type),
          summary: start ? '' : summary(t, node, names),
          portLabels: ports.map((port) => (ports.length > 1 ? portLabel(t, node, port) : null)),
          mark: marks.get(node.id),
        },
      ];
    }),
  );
}
