// F19 §9.9 results of one-time emails and automations (slice F19.20 part 1).
import {
  decodePublicId,
  encodePublicId,
  type JourneyGraph,
  type broadcastStats,
  type journeyResults,
  type journeyResultsList,
} from '@commerce/contracts';
import { db, desc, eq, inArray, schema } from '@commerce/db';
import { environmentOf, notFound } from '../attributes/support.js';
import type { OperationHandler } from '../gateway/handlers.js';
import { findBroadcast, broadcastId } from '../broadcasts/store.js';
import { BY_NODE, broadcastCounts, presentCounts, resultCounts } from './counts.js';
import { attributionRule } from './rule.js';

const journeyUuid = (ref: string): string => {
  const id = decodePublicId('jrn', ref);
  if (!id) throw notFound('id');
  return id;
};

/** The steps of the newest version in the order customers reach them, with the email each sends. */
async function stepsInOrder(journeyId: string): Promise<Map<string, string | null>> {
  const [version] = await db
    .select({ graph: schema.journeyVersion.graph })
    .from(schema.journeyVersion)
    .where(eq(schema.journeyVersion.journey_id, journeyId))
    .orderBy(desc(schema.journeyVersion.version_number))
    .limit(1);
  const graph = version?.graph as JourneyGraph | undefined;
  if (!graph) return new Map();
  const reached = new Set(
    graph.nodes.filter((node) => node.type === 'trigger').map((node) => node.id),
  );
  // A set is read in the order it grows, so this walks the steps level by level.
  for (const id of reached) {
    for (const edge of graph.edges) if (edge.from === id) reached.add(edge.to);
  }
  const templates = new Map<string, string>();
  for (const node of graph.nodes) {
    const ref = node.config['template_id'];
    const id = typeof ref === 'string' ? decodePublicId('tpl', ref) : null;
    if (id) templates.set(node.id, id);
  }
  const names = new Map(
    templates.size === 0
      ? []
      : (
          await db
            .select({ id: schema.messageTemplate.id, name: schema.messageTemplate.name })
            .from(schema.messageTemplate)
            .where(inArray(schema.messageTemplate.id, [...new Set(templates.values())]))
        ).map((row) => [row.id, row.name] as const),
  );
  return new Map([...reached].map((id) => [id, names.get(templates.get(id) ?? '') ?? null]));
}

export const resultHandlers = {
  broadcast: (async (input, context) => {
    const environment = environmentOf(context);
    const row = await findBroadcast(input.id);
    const counts = (await resultCounts('broadcast_id', [row.id])).get(row.id);
    return {
      broadcast_id: broadcastId(row.id),
      attribution: await attributionRule(environment.id),
      ...broadcastCounts(counts, row),
    };
  }) satisfies OperationHandler<typeof broadcastStats>,

  journey: (async (input, context) => {
    const environment = environmentOf(context);
    const id = journeyUuid(input.id);
    const [journey] = await db
      .select({ id: schema.journey.id })
      .from(schema.journey)
      .where(eq(schema.journey.id, id))
      .limit(1);
    if (!journey) throw notFound('id');
    const total = (await resultCounts('journey_id', [id])).get(id);
    const steps = await resultCounts('journey_id', [id], true);
    const order = await stepsInOrder(id);
    const places = [...order.keys()];
    const place = (node: string) => {
      const found = places.indexOf(node);
      return found < 0 ? places.length : found;
    };
    return {
      journey_id: encodePublicId('jrn', id),
      attribution: await attributionRule(environment.id),
      total: presentCounts(total),
      steps: [...steps]
        .map(([key, counts]) => {
          const node = key.slice(key.indexOf(BY_NODE) + 1);
          return { node_id: node, email_name: order.get(node) ?? null, ...presentCounts(counts) };
        })
        .filter((step) => step.node_id !== '')
        .sort((a, b) => place(a.node_id) - place(b.node_id) || a.node_id.localeCompare(b.node_id)),
    };
  }) satisfies OperationHandler<typeof journeyResults>,

  journeyList: (async (input, context) => {
    const environment = environmentOf(context);
    const ids = input.journey_ids.map(journeyUuid);
    const known = new Set(
      (
        await db
          .select({ id: schema.journey.id })
          .from(schema.journey)
          .where(inArray(schema.journey.id, ids))
      ).map((row) => row.id),
    );
    const counts = await resultCounts('journey_id', [...known]);
    return {
      attribution: await attributionRule(environment.id),
      items: ids
        .filter((id) => known.has(id))
        .map((id) => ({
          journey_id: encodePublicId('jrn', id),
          ...presentCounts(counts.get(id)),
        })),
    };
  }) satisfies OperationHandler<typeof journeyResultsList>,
};
