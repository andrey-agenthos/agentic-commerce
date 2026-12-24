import { allocate, max, min, percentOf, sum } from '../money.js';
import type { RewardValueType } from './types.js';

// F13 §8.5.2 – §8.5.4 (slice F13.6): group matching of line offers over a unit pool, the instances
// it forms and the reward of each unit. Pure and deterministic: slots are the cart lines (all units
// of a line share its price), so the algorithms count units per line instead of expanding them.

export type Order = 'most_expensive_first' | 'cheapest_first';
export type Role = 'qualifier' | 'reward' | 'both';

/** A cart line as the matcher sees it: its units still in the pool at its catalogue unit price. */
export type Slot = {
  key: number;
  lineId: string;
  sortIndex: number;
  /** 4-decimal unit price after step 2. */
  price: bigint;
  /** Units still in the pool. */
  available: number;
};

export type MatchGroup = {
  quantity: number;
  role: Role;
  /** §8.5.2 `selection_order(g)`. */
  order: Order;
  /** Keys of the slots that can fill the group (`E[g]`). */
  eligible: number[];
};

/** Units of each slot assigned to each group (`assignment[g]`: slot key → units). */
export type Assignment = Map<number, number>[];

export type Shape = 'disjoint' | 'identical' | 'overlapping';

/** The unit of an instance: the slot it comes from and the group it fills. */
export type InstanceUnit = { slot: Slot; group: number };

/** §8.5.2 `selection_order(g)`. */
export function selectionOrder(
  role: Role,
  unitSelection: Order,
  rewardUnitSelection: Order,
): Order {
  return role === 'reward' ? rewardUnitSelection : unitSelection;
}

/** Slots in an order, ties by `sort_index`, then line id. */
export function bySelection(order: Order) {
  return (a: Slot, b: Slot): number =>
    (a.price === b.price ? 0 : a.price < b.price === (order === 'cheapest_first') ? -1 : 1) ||
    a.sortIndex - b.sortIndex ||
    (a.lineId < b.lineId ? -1 : a.lineId > b.lineId ? 1 : 0);
}

/** §8.5.2 `classify(E)`. */
export function classify(groups: readonly MatchGroup[]): Shape {
  const sets = groups.map((group) => new Set(group.eligible));
  const first = sets[0] ?? new Set<number>();
  const same = (a: Set<number>, b: Set<number>) =>
    a.size === b.size && [...a].every((key) => b.has(key));
  if (sets.length > 1 && sets.every((set) => same(set, first))) return 'identical';
  const seen = new Set<number>();
  for (const set of sets) {
    for (const key of set) {
      if (seen.has(key)) return 'overlapping';
    }
    for (const key of set) seen.add(key);
  }
  // A single group is a set identical to itself (mix and match: "any 3 for 199").
  return sets.length === 1 ? 'identical' : 'disjoint';
}

/** `n_max = min_g floor(A[g] / q_g)` before the repeat and per-order limits. */
export function maxInstances(slots: readonly Slot[], groups: readonly MatchGroup[]): number {
  let n = Number.MAX_SAFE_INTEGER;
  for (const group of groups) {
    const available = group.eligible.reduce((acc, key) => acc + (slots[key]?.available ?? 0), 0);
    n = Math.min(n, Math.floor(available / group.quantity));
  }
  return groups.length === 0 ? 0 : n;
}

const emptyAssignment = (groups: readonly MatchGroup[]): Assignment =>
  groups.map(() => new Map<number, number>());

function take(
  slots: readonly Slot[],
  group: MatchGroup,
  count: number,
  remaining: Map<number, number>,
  into: Map<number, number>,
): boolean {
  const ordered = group.eligible.map((key) => slots[key] as Slot).sort(bySelection(group.order));
  let left = count;
  for (const slot of ordered) {
    if (left === 0) break;
    const free = remaining.get(slot.key) ?? 0;
    const used = Math.min(free, left);
    if (used === 0) continue;
    remaining.set(slot.key, free - used);
    into.set(slot.key, (into.get(slot.key) ?? 0) + used);
    left -= used;
  }
  return left === 0;
}

const freeUnits = (slots: readonly Slot[]) =>
  new Map(slots.map((slot) => [slot.key, slot.available]));

/** DISJOINT: every group takes `n · q_g` units of its own lines in its selection order. */
export function disjointAssign(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  n: number,
): { n: number; assignment: Assignment } {
  const assignment = emptyAssignment(groups);
  const remaining = freeUnits(slots);
  groups.forEach((group, index) => {
    take(slots, group, n * group.quantity, remaining, assignment[index] as Map<number, number>);
  });
  return { n, assignment };
}

/**
 * IDENTICAL (`chunk_assign`): units in `unit_selection` order cut into chunks of k = Σ q_g; in
 * each chunk the first r units in `reward_unit_selection` order fill the reward (and `both`)
 * groups, the others the qualifier groups.
 */
export function chunkAssign(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  nMax: number,
  unitSelection: Order,
  rewardUnitSelection: Order,
): { n: number; assignment: Assignment } {
  const assignment = emptyAssignment(groups);
  const keys = groups[0]?.eligible ?? [];
  const units = keys
    .map((key) => slots[key] as Slot)
    .sort(bySelection(unitSelection))
    .flatMap((slot) => Array.from({ length: slot.available }, () => slot));
  const k = groups.reduce((acc, group) => acc + group.quantity, 0);
  const n = Math.min(nMax, Math.floor(units.length / k));
  const rewardGroups = groups
    .map((group, index) => ({ group, index }))
    .filter((entry) => entry.group.role !== 'qualifier');
  const qualifierGroups = groups
    .map((group, index) => ({ group, index }))
    .filter((entry) => entry.group.role === 'qualifier');
  for (let i = 0; i < n; i += 1) {
    const chunk = units.slice(i * k, (i + 1) * k).sort(bySelection(rewardUnitSelection));
    let at = 0;
    for (const { group, index } of [...rewardGroups, ...qualifierGroups]) {
      for (let unit = 0; unit < group.quantity; unit += 1) {
        const slot = chunk[at] as Slot;
        at += 1;
        const into = assignment[index] as Map<number, number>;
        into.set(slot.key, (into.get(slot.key) ?? 0) + 1);
      }
    }
  }
  return { n, assignment };
}

// --- Min-cost flow (successive shortest paths, Bellman–Ford: the costs can be negative) --------

type Edge = { to: number; cap: number; cost: bigint; flow: number; rev: number };

class Network {
  readonly edges: Edge[][];

  constructor(size: number) {
    this.edges = Array.from({ length: size }, () => []);
  }

  add(from: number, to: number, cap: number, cost: bigint): Edge {
    const forward: Edge = { to, cap, cost, flow: 0, rev: this.edges[to]?.length ?? 0 };
    const backward: Edge = {
      to: from,
      cap: 0,
      cost: -cost,
      flow: 0,
      rev: this.edges[from]?.length ?? 0,
    };
    this.edges[from]?.push(forward);
    this.edges[to]?.push(backward);
    return forward;
  }

  /** Pushes up to `limit` units from `s` to `t` along cheapest paths; returns the flow pushed. */
  flow(s: number, t: number, limit: number): number {
    let pushed = 0;
    const size = this.edges.length;
    while (pushed < limit) {
      const dist: (bigint | null)[] = Array.from({ length: size }, () => null);
      const via: ({ node: number; edge: number } | null)[] = Array.from(
        { length: size },
        () => null,
      );
      dist[s] = 0n;
      for (let round = 0; round < size; round += 1) {
        let changed = false;
        for (let node = 0; node < size; node += 1) {
          const at = dist[node];
          if (at === null || at === undefined) continue;
          for (const [index, edge] of (this.edges[node] ?? []).entries()) {
            if (edge.cap - edge.flow <= 0) continue;
            const next = at + edge.cost;
            const known = dist[edge.to];
            if (known === null || known === undefined || next < known) {
              dist[edge.to] = next;
              via[edge.to] = { node, edge: index };
              changed = true;
            }
          }
        }
        if (!changed) break;
      }
      if (dist[t] === null) break;
      let bottleneck = limit - pushed;
      for (let node = t; node !== s;) {
        const step = via[node] as { node: number; edge: number };
        const edge = this.edges[step.node]?.[step.edge] as Edge;
        bottleneck = Math.min(bottleneck, edge.cap - edge.flow);
        node = step.node;
      }
      for (let node = t; node !== s;) {
        const step = via[node] as { node: number; edge: number };
        const edge = this.edges[step.node]?.[step.edge] as Edge;
        edge.flow += bottleneck;
        const back = this.edges[edge.to]?.[edge.rev] as Edge;
        back.flow -= bottleneck;
        node = step.node;
      }
      pushed += bottleneck;
    }
    return pushed;
  }
}

const PRICE_WEIGHT = 1_000_000n;

function network(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  n: number,
  withCosts: boolean,
): { net: Network; links: { group: number; slot: number; edge: Edge }[] } {
  const k = groups.length;
  const source = 0;
  const sink = k + slots.length + 1;
  const net = new Network(sink + 1);
  const total = slots.reduce((acc, slot) => acc + slot.available, 0);
  const links: { group: number; slot: number; edge: Edge }[] = [];
  groups.forEach((group, g) => {
    net.add(source, 1 + g, n * group.quantity, 0n);
    for (const key of group.eligible) {
      const slot = slots[key] as Slot;
      const sign = group.order === 'cheapest_first' ? 1n : -1n;
      const cost = withCosts ? sign * slot.price * PRICE_WEIGHT + BigInt(slot.sortIndex) : 0n;
      links.push({ group: g, slot: key, edge: net.add(1 + g, 1 + k + key, total, cost) });
    }
  });
  for (const slot of slots) net.add(1 + k + slot.key, sink, slot.available, 0n);
  return { net, links };
}

/**
 * OVERLAPPING, small (`flow_assign`): the largest n whose network carries n · Σ q_g (binary
 * search on max flow), then the cheapest such flow by the selection orders of the groups.
 */
export function flowAssign(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  nMax: number,
): { n: number; assignment: Assignment } {
  const k = groups.reduce((acc, group) => acc + group.quantity, 0);
  const sink = groups.length + slots.length + 1;
  const feasible = (n: number) =>
    network(slots, groups, n, false).net.flow(0, sink, n * k) === n * k;
  let low = 0;
  let high = nMax;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (feasible(mid)) low = mid;
    else high = mid - 1;
  }
  const assignment = emptyAssignment(groups);
  if (low === 0) return { n: 0, assignment };
  const { net, links } = network(slots, groups, low, true);
  net.flow(0, sink, low * k);
  for (const link of links) {
    if (link.edge.flow <= 0) continue;
    const into = assignment[link.group] as Map<number, number>;
    into.set(link.slot, (into.get(link.slot) ?? 0) + link.edge.flow);
  }
  return { n: low, assignment };
}

/** OVERLAPPING, large (`greedy_assign`): instance by instance, the scarcest group first. */
export function greedyAssign(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  nMax: number,
  sortOrders: readonly number[],
): { n: number; assignment: Assignment } {
  const availableOf = (group: MatchGroup) =>
    group.eligible.reduce((acc, key) => acc + (slots[key]?.available ?? 0), 0);
  const ordered = groups
    .map((group, index) => ({ group, index, available: availableOf(group) }))
    .sort(
      (a, b) =>
        a.available * b.group.quantity - b.available * a.group.quantity ||
        (sortOrders[a.index] ?? 0) - (sortOrders[b.index] ?? 0) ||
        a.index - b.index,
    );
  const assignment = emptyAssignment(groups);
  const remaining = freeUnits(slots);
  let n = 0;
  while (n < nMax) {
    const tentative = new Map(remaining);
    const taken = groups.map(() => new Map<number, number>());
    const filled = ordered.every(({ group, index }) =>
      take(slots, group, group.quantity, tentative, taken[index] as Map<number, number>),
    );
    if (!filled) break;
    for (const [key, value] of tentative) remaining.set(key, value);
    taken.forEach((units, index) => {
      const into = assignment[index] as Map<number, number>;
      for (const [key, count] of units) into.set(key, (into.get(key) ?? 0) + count);
    });
    n += 1;
  }
  return { n, assignment };
}

/** §8.5.2 the size bound of the optimal matcher. */
export const FLOW_LIMIT = { lines: 200, groups: 10 } as const;

/** §8.5.2: the instances the offer forms and the units each group takes. */
export function matchGroups(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  nMax: number,
  options: { unitSelection: Order; rewardUnitSelection: Order; sortOrders: readonly number[] },
): { n: number; assignment: Assignment; shape: Shape; matcher: string } {
  const shape = classify(groups);
  if (shape === 'disjoint')
    return { ...disjointAssign(slots, groups, nMax), shape, matcher: shape };
  if (shape === 'identical') {
    return {
      ...chunkAssign(slots, groups, nMax, options.unitSelection, options.rewardUnitSelection),
      shape,
      matcher: shape,
    };
  }
  const size = groups.reduce((acc, group) => acc + group.eligible.length, 0);
  if (size <= FLOW_LIMIT.lines && groups.length <= FLOW_LIMIT.groups) {
    return { ...flowAssign(slots, groups, nMax), shape, matcher: 'flow' };
  }
  return { ...greedyAssign(slots, groups, nMax, options.sortOrders), shape, matcher: 'greedy' };
}

/**
 * §8.5.3 `build_instances`: per group the assigned units by price (most expensive first, then
 * `sort_index`); instance i takes units `[i·q_g, (i+1)·q_g)` of every group.
 */
export function buildInstances(
  slots: readonly Slot[],
  groups: readonly MatchGroup[],
  assignment: Assignment,
  n: number,
): InstanceUnit[][] {
  const perGroup = groups.map((_, g) =>
    [...(assignment[g] ?? new Map<number, number>()).entries()]
      .map(([key, units]) => ({ slot: slots[key] as Slot, units }))
      .sort((a, b) => bySelection('most_expensive_first')(a.slot, b.slot))
      .flatMap(({ slot, units }) => Array.from({ length: units }, () => slot)),
  );
  const instances: InstanceUnit[][] = [];
  for (let i = 0; i < n; i += 1) {
    const instance: InstanceUnit[] = [];
    groups.forEach((group, g) => {
      for (const slot of (perGroup[g] ?? []).slice(i * group.quantity, (i + 1) * group.quantity)) {
        instance.push({ slot, group: g });
      }
    });
    instances.push(instance);
  }
  return instances;
}

export type RewardSpec = {
  mode: 'per_item' | 'fixed_off_instance' | 'fixed_instance_price';
  valueType: RewardValueType;
  /** `rc.reward_value ?? rule.reward_value` (4-decimal units); null = none. */
  value: bigint | null;
  /** Per group: `reward_value_override` (percentage, 4-decimal units) or null. */
  overrides: readonly (bigint | null)[];
  roles: readonly Role[];
  /** `rc.bundle_price_amount`. */
  bundlePrice: bigint | null;
  decimals: number;
};

/** The discount of one unit under a value (per unit: percentage, fixed off, fixed price). */
export function unitDiscount(
  valueType: RewardValueType,
  value: bigint,
  price: bigint,
  decimals: number,
): bigint {
  switch (valueType) {
    case 'percentage':
      return min(price, percentOf(price, value, decimals));
    case 'fixed':
      return min(price, value);
    case 'fixed_price':
      return max(0n, price - value);
  }
}

/**
 * §8.5.4 `reward(offer, instances)`: the discount of every unit of every instance, in instance
 * order; `noImprovement` counts the `fixed_instance_price` instances already at or below the price.
 */
export function instanceRewards(
  instances: readonly InstanceUnit[][],
  spec: RewardSpec,
): { units: { unit: InstanceUnit; discount: bigint }[]; noImprovement: number } {
  const out: { unit: InstanceUnit; discount: bigint }[] = [];
  let noImprovement = 0;
  const rewarded = (unit: InstanceUnit) => spec.roles[unit.group] !== 'qualifier';
  for (const instance of instances) {
    const ordered = [...instance].sort((a, b) =>
      bySelection('most_expensive_first')(a.slot, b.slot),
    );
    if (spec.mode === 'per_item') {
      for (const unit of ordered) {
        let d = 0n;
        if (rewarded(unit)) {
          const override = spec.overrides[unit.group] ?? null;
          const value = spec.valueType === 'percentage' ? (override ?? spec.value) : spec.value;
          if (value !== null)
            d = unitDiscount(spec.valueType, value, unit.slot.price, spec.decimals);
        }
        out.push({ unit, discount: d });
      }
      continue;
    }
    const flagged = ordered.filter(rewarded);
    const targets =
      spec.mode === 'fixed_off_instance' ? (flagged.length > 0 ? flagged : ordered) : ordered;
    const total = sum(targets.map((unit) => unit.slot.price));
    let amount = 0n;
    if (spec.bundlePrice !== null) {
      if (spec.mode === 'fixed_off_instance') amount = min(spec.bundlePrice, total);
      else if (total > spec.bundlePrice) amount = total - spec.bundlePrice;
      else noImprovement += 1;
    }
    const shares = allocate(
      amount,
      targets.map((unit) => unit.slot.price),
      spec.decimals,
    );
    const byUnit = new Map<InstanceUnit, bigint>();
    targets.forEach((unit, index) => byUnit.set(unit, shares[index] ?? 0n));
    for (const unit of ordered) out.push({ unit, discount: byUnit.get(unit) ?? 0n });
  }
  return { units: out, noImprovement };
}

/**
 * `amount` over `count` units as equal unit discounts at the minor unit: the first entries take one
 * minor unit more until the sum is exact (01 §6.1). Largest first.
 */
export function spreadUnits(
  amount: bigint,
  count: number,
  decimals: number,
): { units: number; unit_discount: bigint }[] {
  if (count <= 0 || amount <= 0n) return [];
  const minor = 10n ** BigInt(4 - decimals);
  const steps = amount / minor;
  const base = (steps / BigInt(count)) * minor;
  const extra = Number(steps % BigInt(count));
  const out: { units: number; unit_discount: bigint }[] = [];
  if (extra > 0) out.push({ units: extra, unit_discount: base + minor });
  if (count - extra > 0 && base > 0n) out.push({ units: count - extra, unit_discount: base });
  return out;
}
