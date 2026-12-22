// F19 §8.9 journey validation (slice F19.13 part 1): a pure function over the definition and the
// facts about what it references. Errors block publishing, warnings do not. The API collects the
// facts; the step editor can run the same function.
import { AudienceLeafSchema } from '../campaigns/definition.js';
import {
  ContextConditionSchema,
  durationSeconds,
  JOURNEY_EXIT_EVENTS,
  JOURNEY_GOAL_EVENTS,
  JOURNEY_NODE_PORTS,
  JOURNEY_NODE_TYPES,
  JOURNEY_TRIGGER_EVENTS,
  NODE_CONFIG_SCHEMAS,
  nodeKey,
  type ConditionGroup,
  type ContextCondition,
  type DelayConfig,
  type ExitCondition,
  type Goal,
  type IssueCouponConfig,
  type JourneyGraph,
  type JourneyNode,
  type JourneyNodeType,
  type SendEmailConfig,
  type TriggerConfig,
} from './definition.js';

export const JOURNEY_PROBLEM_CODES = [
  'JRN_NO_TRIGGER',
  'JRN_UNREACHABLE_NODE',
  'JRN_CYCLE',
  'JRN_PORT_REQUIRED',
  'JRN_DANGLING_PORT',
  'JRN_NODE_LIMIT',
  'JRN_INVALID_CONFIG',
  'JRN_MISSING_TEMPLATE',
  'JRN_TEMPLATE_NOT_PUBLISHED',
  'JRN_TEMPLATE_CHANNEL_MISMATCH',
  'JRN_TEMPLATE_CONTEXT_MISSING',
  'JRN_TOPIC_REQUIRED',
  'JRN_SENDER_UNVERIFIED',
  'JRN_CHANNEL_NOT_CONFIGURED',
  'JRN_WAIT_TOO_LONG',
  'JRN_GOAL_WINDOW',
  'JRN_SEGMENT_INVALID',
  'JRN_COUPON_TEMPLATE_INVALID',
  'JRN_COUPON_EXPIRES_EARLY',
  'JRN_NO_MESSAGE',
  'JRN_NO_EXIT_ON_ORDER',
  'JRN_TRANSACTIONAL_PROMO',
] as const;
export type JourneyProblemCode = (typeof JOURNEY_PROBLEM_CODES)[number];

export type JourneyProblem = {
  code: JourneyProblemCode;
  severity: 'error' | 'warning';
  node_id: string | null;
  details?: Record<string, unknown>;
};
export type JourneyValidation = { errors: JourneyProblem[]; warnings: JourneyProblem[] };

export type TemplateFacts = {
  channel: string;
  kind: string;
  published: boolean;
  /** Liquid objects the published version reads (`template.required_objects`). */
  requiredObjects: readonly string[];
  /** The `<key>` of every `coupons.<key>` the published version reads. */
  couponKeys: readonly string[];
};

export type JourneyFacts = {
  /** By the id written in the config; a missing entry means the thing does not exist. */
  templates: ReadonlyMap<string, TemplateFacts>;
  vouchers: ReadonlyMap<string, { usable: boolean }>;
  verifiedSenders: ReadonlySet<string>;
  audiences: ReadonlySet<string>;
  emailConfigured: boolean;
  /** Senders only need verification in production (§8.9). */
  production: boolean;
};

export type JourneyDefinition = {
  trigger_config: TriggerConfig;
  entry_filter: ConditionGroup | null;
  exit_conditions: readonly ExitCondition[];
  goal: Goal | null;
  graph: JourneyGraph;
  message_class: 'marketing' | 'transactional';
  default_topic_id: string | null;
};

const MAX_WAIT_SECONDS = 365 * 86_400;
const MAX_GOAL_SECONDS = 90 * 86_400;
const MAX_PATH = 100;

/** The subject objects a trigger can render (BR-F19-52). */
export function triggerObjects(trigger: TriggerConfig): readonly string[] {
  if (trigger.type !== 'event') return [];
  if (trigger.event === 'checkout.abandoned') return ['checkout'];
  if (trigger.event === 'order.created' || trigger.event === 'order.paid') return ['order'];
  if (trigger.event === 'order.fulfillment.delivered') return ['order', 'fulfillment'];
  return [];
}

const isNodeType = (type: string): type is JourneyNodeType =>
  (JOURNEY_NODE_TYPES as readonly string[]).includes(type);

export function validateJourney(
  definition: JourneyDefinition,
  facts: JourneyFacts,
): JourneyValidation {
  const errors: JourneyProblem[] = [];
  const warnings: JourneyProblem[] = [];
  const error = (code: JourneyProblemCode, node: string | null, details?: object) =>
    errors.push({
      code,
      severity: 'error',
      node_id: node,
      ...(details ? { details: details as Record<string, unknown> } : {}),
    });
  const warn = (code: JourneyProblemCode, node: string | null, details?: object) =>
    warnings.push({
      code,
      severity: 'warning',
      node_id: node,
      ...(details ? { details: details as Record<string, unknown> } : {}),
    });
  const { graph, trigger_config: trigger, goal } = definition;

  // Trigger, exits and goal.
  if (trigger.type === 'event') {
    if (!(JOURNEY_TRIGGER_EVENTS as readonly string[]).includes(trigger.event)) {
      error('JRN_NO_TRIGGER', 'start', { event: trigger.event });
    }
  } else if (!facts.audiences.has(trigger.segment_id)) {
    error('JRN_SEGMENT_INVALID', 'start', { segment_id: trigger.segment_id });
  }
  for (const [index, exit] of definition.exit_conditions.entries()) {
    if (!(JOURNEY_EXIT_EVENTS as readonly string[]).includes(exit.event)) {
      error('JRN_INVALID_CONFIG', null, { path: `exit_conditions.${String(index)}.event` });
    }
  }
  if (goal) {
    if (!(JOURNEY_GOAL_EVENTS as readonly string[]).includes(goal.event)) {
      error('JRN_INVALID_CONFIG', null, { path: 'goal.event' });
    }
    if (durationSeconds(goal.window) > MAX_GOAL_SECONDS) error('JRN_GOAL_WINDOW', null);
  }
  if (definition.entry_filter) checkContext(definition.entry_filter, 'start', trigger, error);

  // Shape.
  const nodes = new Map<string, JourneyNode>();
  const keys = new Set<string>();
  for (const node of graph.nodes) {
    if (nodes.has(node.id)) error('JRN_INVALID_CONFIG', node.id, { path: 'id', reason: 'unique' });
    nodes.set(node.id, node);
    const key = nodeKey(node);
    if (keys.has(key)) error('JRN_INVALID_CONFIG', node.id, { path: 'key', reason: 'unique' });
    keys.add(key);
  }
  const start = nodes.get('start');
  const triggers = graph.nodes.filter((node) => node.type === 'trigger');
  if (start?.type !== 'trigger' || triggers.length !== 1) error('JRN_NO_TRIGGER', 'start');

  const out = new Map<string, Map<string, string>>();
  for (const edge of graph.edges) {
    const from = nodes.get(edge.from);
    if (!from || !nodes.has(edge.to) || edge.to === 'start') {
      error('JRN_INVALID_CONFIG', edge.from, { path: 'edges', reason: 'unknown_node' });
      continue;
    }
    if (isNodeType(from.type) && !JOURNEY_NODE_PORTS[from.type].includes(edge.port)) {
      error('JRN_INVALID_CONFIG', from.id, { path: 'edges', reason: 'unknown_port' });
      continue;
    }
    const ports = out.get(edge.from) ?? new Map<string, string>();
    if (ports.has(edge.port)) {
      error('JRN_INVALID_CONFIG', from.id, { path: 'edges', reason: 'port_used_twice' });
    }
    ports.set(edge.port, edge.to);
    out.set(edge.from, ports);
  }
  const next = (id: string) => [...(out.get(id)?.values() ?? [])];

  // Cycles (depth-first), then reachability and path length over the acyclic graph.
  const state = new Map<string, 'open' | 'done'>();
  const order: string[] = [];
  const loop = { found: false };
  const visit = (id: string): void => {
    const seen = state.get(id);
    if (seen === 'open') loop.found = true;
    if (seen) return;
    state.set(id, 'open');
    for (const to of next(id)) visit(to);
    state.set(id, 'done');
    order.unshift(id);
  };
  if (start) visit('start');
  const reachable = new Set(state.keys());
  for (const node of graph.nodes) {
    if (!reachable.has(node.id)) {
      error('JRN_UNREACHABLE_NODE', node.id);
      visit(node.id);
    }
  }
  if (loop.found) error('JRN_CYCLE', null);
  if (!loop.found) {
    const depth = new Map<string, number>([['start', 1]]);
    for (const id of order) {
      const at = depth.get(id);
      if (at === undefined) continue;
      for (const to of next(id)) depth.set(to, Math.max(depth.get(to) ?? 0, at + 1));
    }
    if (Math.max(0, ...depth.values()) > MAX_PATH) error('JRN_NODE_LIMIT', null);
  }

  // Ports and configs.
  let messages = 0;
  const coupons = new Map<string, { node: string; config: IssueCouponConfig }>();
  const configs = new Map<string, unknown>();
  for (const node of graph.nodes) {
    if (!isNodeType(node.type)) {
      error('JRN_INVALID_CONFIG', node.id, { path: 'type' });
      continue;
    }
    for (const port of JOURNEY_NODE_PORTS[node.type]) {
      if (out.get(node.id)?.has(port)) continue;
      if (node.type === 'condition') error('JRN_PORT_REQUIRED', node.id, { port });
      // `not_sent`, `failure` and `limited` fall back to `next` when unconnected.
      else if (port === 'next') warn('JRN_DANGLING_PORT', node.id, { port });
    }
    const parsed = NODE_CONFIG_SCHEMAS[node.type].safeParse(node.config);
    if (!parsed.success) {
      if (node.type === 'send_email' && typeof node.config['template_id'] !== 'string') {
        messages += 1;
        error('JRN_MISSING_TEMPLATE', node.id);
      } else {
        for (const issue of parsed.error.issues.slice(0, 5)) {
          error('JRN_INVALID_CONFIG', node.id, { path: issue.path.join('.') });
        }
      }
      continue;
    }
    configs.set(node.id, parsed.data);
    if (node.type === 'delay') {
      if (durationSeconds((parsed.data as DelayConfig).duration) > MAX_WAIT_SECONDS) {
        error('JRN_WAIT_TOO_LONG', node.id);
      }
    } else if (node.type === 'condition') {
      checkContext(
        (parsed.data as { conditions: ConditionGroup }).conditions,
        node.id,
        trigger,
        error,
      );
    } else if (node.type === 'issue_coupon') {
      const config = parsed.data as IssueCouponConfig;
      coupons.set(nodeKey(node), { node: node.id, config });
      if (!facts.vouchers.get(config.voucher_id)?.usable) {
        error('JRN_COUPON_TEMPLATE_INVALID', node.id);
      }
      if (definition.message_class === 'transactional') warn('JRN_TRANSACTIONAL_PROMO', node.id);
    } else if (node.type === 'send_email') {
      messages += 1;
    }
  }

  // Emails: template, topic, sender, provider and the codes they show.
  const provided = new Set([...triggerObjects(trigger), 'customer', 'event', 'trigger', 'journey']);
  for (const node of graph.nodes) {
    if (node.type !== 'send_email') continue;
    const config = configs.get(node.id) as SendEmailConfig | undefined;
    if (!config) continue;
    const template = facts.templates.get(config.template_id);
    if (!template) {
      error('JRN_MISSING_TEMPLATE', node.id);
      continue;
    }
    if (template.channel !== 'email' || template.kind !== 'message') {
      error('JRN_TEMPLATE_CHANNEL_MISMATCH', node.id);
    }
    if (!template.published) error('JRN_TEMPLATE_NOT_PUBLISHED', node.id);
    const missing = template.requiredObjects.filter(
      (object) => object !== 'coupon' && object !== 'coupons' && !provided.has(object),
    );
    for (const key of template.couponKeys) {
      const coupon = coupons.get(key);
      const waits = coupon ? longestWait(coupon.node, node.id, out, configs) : null;
      if (!coupon || waits === null) {
        missing.push(`coupons.${key}`);
        continue;
      }
      // At least one day of validity must be left when the email goes out.
      if (waits > (coupon.config.validity_days - 1) * 86_400) {
        warn('JRN_COUPON_EXPIRES_EARLY', node.id, { coupon: key });
      }
    }
    if (missing.length > 0) {
      error('JRN_TEMPLATE_CONTEXT_MISSING', node.id, { objects: missing });
    }
    if (definition.message_class === 'marketing' && !config.topic_id) {
      if (!definition.default_topic_id) error('JRN_TOPIC_REQUIRED', node.id);
    }
    if (
      facts.production &&
      config.sender_identity_id &&
      !facts.verifiedSenders.has(config.sender_identity_id)
    ) {
      error('JRN_SENDER_UNVERIFIED', node.id);
    }
  }
  if (messages > 0 && !facts.emailConfigured) error('JRN_CHANNEL_NOT_CONFIGURED', null);
  if (messages === 0) warn('JRN_NO_MESSAGE', null);
  if (
    trigger.type === 'event' &&
    trigger.event === 'checkout.abandoned' &&
    goal?.event !== 'order.created' &&
    !definition.exit_conditions.some((exit) => exit.event === 'order.created')
  ) {
    warn('JRN_NO_EXIT_ON_ORDER', null);
  }
  return { errors, warnings };
}

/** Every leaf is a known rule, and `context` leaves read the trigger's own subject. */
function checkContext(
  group: ConditionGroup,
  node: string,
  trigger: TriggerConfig,
  error: (code: JourneyProblemCode, node: string | null, details?: object) => void,
): void {
  const provided = triggerObjects(trigger);
  for (const condition of group.conditions) {
    if (condition.type === 'group') {
      checkContext(condition as ConditionGroup, node, trigger, error);
      continue;
    }
    if (condition.type !== 'context') {
      // `segment` is checked by its shape only; the audience builder does not offer it.
      const known =
        condition.type === 'segment'
          ? Array.isArray(condition['value'])
          : AudienceLeafSchema.safeParse(condition).success;
      if (!known) error('JRN_INVALID_CONFIG', node, { path: 'conditions' });
      continue;
    }
    const parsed = ContextConditionSchema.safeParse(condition);
    if (!parsed.success) {
      error('JRN_INVALID_CONFIG', node, { path: 'conditions' });
      continue;
    }
    const root = (parsed.data satisfies ContextCondition).path.split('.')[0] ?? '';
    if (root !== 'trigger' && !provided.includes(root)) {
      error('JRN_TEMPLATE_CONTEXT_MISSING', node, { objects: [root] });
    }
  }
}

/** The longest sum of delays on a path from `from` to `to`, or null when `to` is not after it. */
function longestWait(
  from: string,
  to: string,
  out: ReadonlyMap<string, ReadonlyMap<string, string>>,
  configs: ReadonlyMap<string, unknown>,
): number | null {
  const memo = new Map<string, number | null>();
  const open = new Set<string>();
  const walk = (id: string): number | null => {
    if (id === to) return 0;
    const known = memo.get(id);
    if (known !== undefined) return known;
    if (open.has(id)) return null;
    open.add(id);
    const config = configs.get(id) as Partial<DelayConfig> | undefined;
    const own =
      config?.mode === 'duration' ? durationSeconds(config.duration as DelayConfig['duration']) : 0;
    let best: number | null = null;
    for (const next of out.get(id)?.values() ?? []) {
      const rest = walk(next);
      if (rest !== null && (best === null || rest + own > best)) best = rest + own;
    }
    open.delete(id);
    memo.set(id, best);
    return best;
  };
  return walk(from);
}
