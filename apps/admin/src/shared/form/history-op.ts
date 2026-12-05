import { defineOperation, listInput, listOutput } from '@commerce/contracts';
import { z } from 'zod';

/**
 * STUB (91 rule 3): `history.list` is owned by F25 §9.6 and reads the F02 audit log, which F02.10
 * is still writing. The panel is built against this interface; the contract moves to
 * `packages/contracts` with the handler.
 */
export const ACTOR_TYPES = ['user', 'app', 'api_key', 'automation', 'mcp'] as const;
export type ActorType = (typeof ACTOR_TYPES)[number];

export const HistoryEntrySchema = z.object({
  id: z.string(),
  actor: z.object({ type: z.enum(ACTOR_TYPES), name: z.string() }),
  action: z.string(),
  occurred_at: z.string(),
  changes: z.array(
    z.object({ field: z.string(), before: z.unknown().optional(), after: z.unknown().optional() }),
  ),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

export const historyListStub = defineOperation({
  name: 'history.list',
  surface: 'admin',
  kind: 'list',
  title: 'List history',
  summary: 'Audit entries of one entity with field diffs (stub until F02.10 and F25).',
  input: listInput({
    entity_type: z.string().min(1),
    entity_id: z.string().min(1),
    actor_type: z.enum(ACTOR_TYPES).optional(),
  }),
  output: listOutput(HistoryEntrySchema),
  permissions: ['dashboard:read'],
});
