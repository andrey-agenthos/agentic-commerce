// F16 §8.2–§8.5: the transaction ledger as pure functions over events. Amounts are bigint units of
// 10^-4 (numeric(19,4)); nothing here reads the database, so the result depends only on the event
// set (order-independent, §8.2) and is unit-testable.

export type LedgerEventType =
  | 'authorization_request'
  | 'authorization_action_required'
  | 'authorization_success'
  | 'authorization_failure'
  | 'authorization_adjustment'
  | 'authorization_expired'
  | 'charge_request'
  | 'charge_action_required'
  | 'charge_success'
  | 'charge_failure'
  | 'charge_back'
  | 'charge_back_reversal'
  | 'refund_request'
  | 'refund_success'
  | 'refund_failure'
  | 'refund_reverse'
  | 'cancel_request'
  | 'cancel_success'
  | 'cancel_failure'
  | 'info';

export type LedgerEvent = {
  id: string;
  type: LedgerEventType;
  /** Null only for `info`. */
  amount: bigint | null;
  psp_reference: string | null;
  related_event_id: string | null;
  occurred_at: Date;
  created_at: Date;
};

export type LedgerAction = 'charge' | 'refund' | 'cancel';

export type LedgerState =
  | 'initiated'
  | 'action_required'
  | 'pending'
  | 'authorized'
  | 'partially_charged'
  | 'charged'
  | 'partially_refunded'
  | 'refunded'
  | 'canceled'
  | 'failed'
  | 'expired'
  | 'chargeback';

export type LedgerAmounts = {
  authorized: bigint;
  authorizePending: bigint;
  charged: bigint;
  chargePending: bigint;
  refunded: bigint;
  refundPending: bigint;
  canceled: bigint;
  cancelPending: bigint;
  chargeback: bigint;
  capturedTotal: bigint;
};

export type Recomputed = LedgerAmounts & {
  state: LedgerState;
  /** Values the recompute had to clamp, and captures beyond the authorization (§8.2 step 4). */
  anomalies: string[];
  /** The first authorization success; the caller adds the validity window. */
  firstAuthorizedAt: Date | null;
  /** The first charge success (refund windows, §8.4). */
  firstChargedAt: Date | null;
  lastEventAt: Date | null;
};

type Family = 'authorization' | 'charge' | 'refund' | 'cancel';

const FAMILY: Partial<Record<LedgerEventType, Family>> = {
  authorization_request: 'authorization',
  authorization_action_required: 'authorization',
  authorization_success: 'authorization',
  authorization_failure: 'authorization',
  charge_request: 'charge',
  charge_action_required: 'charge',
  charge_success: 'charge',
  charge_failure: 'charge',
  refund_request: 'refund',
  refund_success: 'refund',
  refund_failure: 'refund',
  cancel_request: 'cancel',
  cancel_success: 'cancel',
  cancel_failure: 'cancel',
};

const isRequest = (type: LedgerEventType) => type.endsWith('_request');
const isActionRequired = (type: LedgerEventType) => type.endsWith('_action_required');
const isTerminal = (type: LedgerEventType) =>
  FAMILY[type] !== undefined && (type.endsWith('_success') || type.endsWith('_failure'));

/** Events in arrival order: `(created_at, id)`. */
const byArrival = (a: LedgerEvent, b: LedgerEvent) =>
  a.created_at.getTime() - b.created_at.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

const amountOf = (event: LedgerEvent) => event.amount ?? 0n;
const sum = (events: readonly LedgerEvent[]) => events.reduce((acc, e) => acc + amountOf(e), 0n);

/** One request of a family with the action-required events that answer it (§8.2). */
type RequestGroup = {
  family: Family;
  request: LedgerEvent;
  actions: LedgerEvent[];
  resolvedBy: LedgerEvent | null;
};

const refsOf = (group: RequestGroup) =>
  new Set(
    [group.request, ...group.actions]
      .map((event) => event.psp_reference)
      .filter((ref): ref is string => ref !== null),
  );
const idsOf = (group: RequestGroup) =>
  new Set([group.request.id, ...group.actions.map((e) => e.id)]);

/**
 * Groups requests with their action-required events and matches terminal results to them:
 * `related_event_id` first, then `psp_reference`, then the time/amount fallback for requests
 * without a reference. Each result resolves at most one request; ties go by arrival order.
 */
function matchRequests(events: readonly LedgerEvent[]): RequestGroup[] {
  const ordered = [...events].sort(byArrival);
  const groups: RequestGroup[] = [];
  for (const event of ordered) {
    const family = FAMILY[event.type];
    if (family === undefined) continue;
    if (isRequest(event.type)) {
      groups.push({ family, request: event, actions: [], resolvedBy: null });
    }
  }
  // Action-required events answer their own request; without one they stand for it.
  for (const event of ordered) {
    const family = FAMILY[event.type];
    if (family === undefined || !isActionRequired(event.type)) continue;
    const candidates = groups.filter((group) => group.family === family);
    const owner =
      candidates.find(
        (group) => event.related_event_id !== null && idsOf(group).has(event.related_event_id),
      ) ??
      candidates.find(
        (group) => event.psp_reference !== null && refsOf(group).has(event.psp_reference),
      ) ??
      candidates.find(
        (group) =>
          group.request.psp_reference === null &&
          group.actions.length === 0 &&
          byArrival(group.request, event) <= 0 &&
          group.request.amount === event.amount,
      );
    if (owner) owner.actions.push(event);
    else groups.push({ family, request: event, actions: [], resolvedBy: null });
  }
  const terminals = ordered.filter((event) => isTerminal(event.type));
  const used = new Set<string>();
  const passes: ((group: RequestGroup, terminal: LedgerEvent) => boolean)[] = [
    (group, terminal) =>
      terminal.related_event_id !== null && idsOf(group).has(terminal.related_event_id),
    (group, terminal) =>
      terminal.psp_reference !== null && refsOf(group).has(terminal.psp_reference),
    (group, terminal) =>
      group.request.psp_reference === null &&
      byArrival(group.request, terminal) <= 0 &&
      terminal.amount === (group.actions.at(-1) ?? group.request).amount,
  ];
  for (const pass of passes) {
    for (const terminal of terminals) {
      if (used.has(terminal.id)) continue;
      const family = FAMILY[terminal.type];
      // BR-F16-32: an offline payment that never arrives is canceled by a `cancel_success` that
      // names the charge request it settles (`related_event_id`); no PSP is involved.
      const offlineCancel = terminal.type === 'cancel_success' && pass === passes[0];
      const group = groups.find(
        (candidate) =>
          (candidate.family === family || (offlineCancel && candidate.family === 'charge')) &&
          candidate.resolvedBy === null &&
          pass(candidate, terminal),
      );
      if (group) {
        group.resolvedBy = terminal;
        used.add(terminal.id);
      }
    }
  }
  return groups;
}

/** §8.2 recompute_amounts plus §8.3 derive_state. */
export function recompute(
  events: readonly LedgerEvent[],
  options: { captureExceedingAuthorization?: boolean } = {},
): Recomputed {
  const all = events.filter((event) => event.type !== 'info');
  const of = (type: LedgerEventType) => all.filter((event) => event.type === type);
  const groups = matchRequests(all);
  const pending = (family: Family) =>
    groups
      .filter((group) => group.family === family && group.resolvedBy === null)
      .reduce((acc, group) => acc + amountOf(group.actions.at(-1) ?? group.request), 0n);

  const successes = of('authorization_success');
  const adjustments = of('authorization_adjustment');
  let authTotal: bigint;
  if (adjustments.length === 0) authTotal = sum(successes);
  else {
    const last = [...adjustments].sort(
      (a, b) =>
        a.occurred_at.getTime() - b.occurred_at.getTime() ||
        a.created_at.getTime() - b.created_at.getTime(),
    )[adjustments.length - 1] as LedgerEvent;
    authTotal =
      amountOf(last) +
      sum(successes.filter((event) => event.occurred_at.getTime() > last.occurred_at.getTime()));
  }
  const captured = sum(of('charge_success'));
  let refunded = sum(of('refund_success')) - sum(of('refund_reverse'));
  let canceled = sum(of('cancel_success'));
  const expired = sum(of('authorization_expired'));
  let chargeback = sum(of('charge_back')) - sum(of('charge_back_reversal'));
  const consumesAuth = authTotal > 0n;
  let authorized = consumesAuth ? authTotal - captured - canceled - expired : 0n;
  let charged = captured - refunded - chargeback;

  const anomalies: string[] = [];
  const clamp = (name: string, value: bigint) => {
    if (value >= 0n) return value;
    anomalies.push(name);
    return 0n;
  };
  authorized = clamp('authorized', authorized);
  charged = clamp('charged', charged);
  refunded = clamp('refunded', refunded);
  canceled = clamp('canceled', canceled);
  chargeback = clamp('chargeback', chargeback);
  if (consumesAuth && captured > authTotal && options.captureExceedingAuthorization !== true) {
    anomalies.push('captured_exceeds_authorization');
  }

  const amounts: LedgerAmounts = {
    authorized,
    authorizePending: pending('authorization'),
    charged,
    chargePending: pending('charge'),
    refunded,
    refundPending: pending('refund'),
    canceled,
    cancelPending: pending('cancel'),
    chargeback,
    capturedTotal: captured,
  };
  const earliest = (list: LedgerEvent[]) =>
    list.length === 0
      ? null
      : new Date(Math.min(...list.map((event) => event.occurred_at.getTime())));
  return {
    ...amounts,
    state: deriveState(amounts, groups, all, expired),
    anomalies,
    firstAuthorizedAt: earliest(successes),
    firstChargedAt: earliest(of('charge_success')),
    lastEventAt:
      events.length === 0
        ? null
        : new Date(Math.max(...events.map((event) => event.created_at.getTime()))),
  };
}

/** §8.3. */
function deriveState(
  t: LedgerAmounts,
  groups: readonly RequestGroup[],
  events: readonly LedgerEvent[],
  expired: bigint,
): LedgerState {
  if (t.chargeback > 0n && t.charged === 0n) return 'chargeback';
  if (t.refunded > 0n) {
    return t.charged === 0n && t.authorized === 0n ? 'refunded' : 'partially_refunded';
  }
  if (t.charged > 0n) return t.authorized > 0n ? 'partially_charged' : 'charged';
  if (t.authorized > 0n) return 'authorized';
  if (t.canceled > 0n) return 'canceled';
  if (expired > 0n) return 'expired';
  const pendingSum = t.authorizePending + t.chargePending + t.refundPending + t.cancelPending;
  if (pendingSum > 0n) {
    const open = groups
      .filter((group) => group.resolvedBy === null)
      .sort((a, b) => byArrival(a.actions.at(-1) ?? a.request, b.actions.at(-1) ?? b.request));
    const last = open.at(-1);
    return last && (last.actions.length > 0 || isActionRequired(last.request.type))
      ? 'action_required'
      : 'pending';
  }
  const lastTerminal = [...events]
    .filter((event) => isTerminal(event.type))
    .sort(byArrival)
    .at(-1);
  if (lastTerminal?.type.endsWith('_failure')) return 'failed';
  return 'initiated';
}

/** §8.4 derive_actions. */
export function deriveActions(
  t: LedgerAmounts & { firstChargedAt: Date | null },
  gateway: { kind: string; capabilities: Record<string, unknown> },
  restricted: readonly LedgerAction[] | null,
  now: Date = new Date(),
): LedgerAction[] {
  const caps = gateway.capabilities;
  const manual = gateway.kind === 'manual';
  const actions = new Set<LedgerAction>();
  if (t.authorized > 0n && t.chargePending < t.authorized && (caps['charge'] === true || manual)) {
    actions.add('charge');
  }
  if (t.authorized > 0n && t.cancelPending === 0n && caps['void'] === true) actions.add('cancel');
  if (manual && t.chargePending > 0n) actions.add('cancel');
  const windowDays = caps['refund_after_days'];
  const withinWindow =
    typeof windowDays !== 'number' ||
    t.firstChargedAt === null ||
    now.getTime() - t.firstChargedAt.getTime() <= windowDays * 86_400_000;
  if (t.charged - t.refundPending > 0n && (caps['refund'] === true || manual) && withinWindow) {
    actions.add('refund');
  }
  const out = (['charge', 'refund', 'cancel'] as const).filter((action) => actions.has(action));
  return restricted === null ? out : out.filter((action) => restricted.includes(action));
}

export type ChargeStatus = 'none' | 'partial' | 'full' | 'overcharged';
export type AuthorizeStatus = 'none' | 'partial' | 'full';

export type PaymentStatuses = {
  charge_status: ChargeStatus;
  authorize_status: AuthorizeStatus;
  charged: bigint;
  authorized: bigint;
  pending: bigint;
  /** charged + authorized − entitled: negative is still to pay, positive is surplus. */
  balance: bigint;
};

/** §8.5 compute_statuses: pure; `entitled ≥ 0`, one currency. */
export function computeStatuses(
  entitled: bigint,
  transactions: readonly Pick<
    LedgerAmounts,
    'charged' | 'authorized' | 'authorizePending' | 'chargePending'
  >[],
): PaymentStatuses {
  const charged = transactions.reduce((acc, t) => acc + t.charged, 0n);
  const authorized = transactions.reduce((acc, t) => acc + t.authorized, 0n);
  const pending = transactions.reduce((acc, t) => acc + t.authorizePending + t.chargePending, 0n);
  let chargeStatus: ChargeStatus;
  if (entitled === 0n) chargeStatus = charged > 0n ? 'overcharged' : 'full';
  else if (charged === 0n) chargeStatus = 'none';
  else if (charged < entitled) chargeStatus = 'partial';
  else if (charged === entitled) chargeStatus = 'full';
  else chargeStatus = 'overcharged';
  const covered = charged + authorized;
  let authorizeStatus: AuthorizeStatus;
  if (entitled === 0n) authorizeStatus = 'full';
  else if (covered === 0n) authorizeStatus = 'none';
  else if (covered < entitled) authorizeStatus = 'partial';
  else authorizeStatus = 'full';
  return {
    charge_status: chargeStatus,
    authorize_status: authorizeStatus,
    charged,
    authorized,
    pending,
    balance: covered - entitled,
  };
}
