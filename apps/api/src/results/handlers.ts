// F19 §9.9 results of one-time emails and automations (slice F19.20 part 1).
import {
  decodePublicId,
  encodePublicId,
  type broadcastStats,
  type journeyResults,
  type journeyResultsList,
} from '@commerce/contracts';
import { db, eq, inArray, schema } from '@commerce/db';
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
    return {
      journey_id: encodePublicId('jrn', id),
      attribution: await attributionRule(environment.id),
      total: presentCounts(total),
      steps: [...steps]
        .map(([key, counts]) => ({
          node_id: key.slice(key.indexOf(BY_NODE) + 1),
          ...presentCounts(counts),
        }))
        .filter((step) => step.node_id !== '')
        .sort((a, b) => a.node_id.localeCompare(b.node_id)),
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
