import {
  ApiError,
  assertExpectedVersion,
  decodePublicId,
  encodePublicId,
  resolveList,
  type AudienceDefinition,
  type Segment,
  type segmentCreate,
  type segmentDelete,
  type segmentGet,
  type segmentList,
  type segmentPreview,
  type segmentUpdate,
} from '@commerce/contracts';
import { and, db, eq, inArray, isNull, schema, sql } from '@commerce/db';
import { environmentOf, invalid, notFound, writeAudit } from '../attributes/support.js';
import { audienceInUse } from '../broadcasts/runtime.js';
import { customerCards } from '../customers/match-rules.js';
import type { OperationContext, OperationHandler } from '../gateway/handlers.js';
import { countDefinition, type AudienceUsage } from './audiences.js';
import { maskAddress } from './consent-tokens.js';
import { inOrder, pageIds } from './list.js';
import type { AutomationDependencies } from './ports.js';

// F19 §9.3 audiences (slice F19.5 part 1).

const MAX_AUDIENCES = 500;
type Row = schema.SegmentRow;

function present(row: Row): Segment {
  return {
    id: encodePublicId('seg', row.id),
    name: row.name,
    description: row.description,
    kind: row.kind,
    definition: row.definition as AudienceDefinition,
    member_count: row.member_count,
    member_count_reachable_email: row.member_count_reachable_email,
    counted_at: row.counted_at?.toISOString() ?? null,
    version: row.version,
    created_at: row.created_at.toISOString(),
    updated_at: row.updated_at.toISOString(),
  };
}

async function find(environmentId: string, ref: string, lock = false): Promise<Row> {
  const id = decodePublicId('seg', ref);
  if (!id) throw notFound('id');
  const query = db
    .select()
    .from(schema.segment)
    .where(
      and(
        eq(schema.segment.environment_id, environmentId),
        eq(schema.segment.id, id),
        isNull(schema.segment.archived_at),
      ),
    )
    .limit(1);
  const [row] = await (lock ? query.for('update') : query);
  if (!row) throw notFound('id');
  return row;
}

async function assertNameFree(environmentId: string, name: string, except?: string): Promise<void> {
  const found = await db.execute(sql`
    select 1 from segment
     where environment_id = ${environmentId}::uuid and archived_at is null
       and lower(name) = lower(${name})
       ${except ? sql`and id <> ${except}::uuid` : sql``}
     limit 1`);
  if (found.rows.length > 0) throw invalid('name', 'taken');
}

export function segmentHandlers(deps: AutomationDependencies, usage: AudienceUsage) {
  const counted = async (definition: AudienceDefinition) => {
    const now = deps.now();
    const { count, reachableEmail } = await countDefinition(definition, now);
    return { member_count: count, member_count_reachable_email: reachableEmail, counted_at: now };
  };
  const audit = (
    context: OperationContext,
    action: 'create' | 'update' | 'delete',
    before: Row | null,
    after: Row | null,
  ) => {
    const row = after ?? before;
    return writeAudit(deps.audit, context, {
      operation: `segment.${action}`,
      action,
      resource: { type: 'segment', id: row?.id ?? '', display: row?.name ?? '' },
      before,
      after,
    });
  };

  return {
    create: (async (input, context) => {
      const environment = environmentOf(context);
      const [total] = (
        await db.execute<{ n: string }>(sql`
          select count(*) as n from segment
           where environment_id = ${environment.id}::uuid and archived_at is null`)
      ).rows;
      if (Number(total?.n ?? 0) >= MAX_AUDIENCES) {
        throw new ApiError(
          {
            code: 'LIMIT_EXCEEDED',
            message: `An environment can have at most ${String(MAX_AUDIENCES)} audiences.`,
            details: { limit: MAX_AUDIENCES },
          },
          { status: 422 },
        );
      }
      await assertNameFree(environment.id, input.name);
      const [row] = await db
        .insert(schema.segment)
        .values({
          environment_id: environment.id,
          name: input.name,
          description: input.description ?? null,
          definition: input.definition,
          ...(await counted(input.definition)),
          created_by_type: context.principal.actor.type,
          created_by_id: context.principal.actor.id,
        })
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'create', null, row);
      return present(row);
    }) satisfies OperationHandler<typeof segmentCreate>,

    update: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await find(environment.id, input.id, true);
      assertExpectedVersion(before.version, input.expected_version);
      if (input.name !== undefined) await assertNameFree(environment.id, input.name, before.id);
      const [row] = await db
        .update(schema.segment)
        .set({
          ...(input.name === undefined ? {} : { name: input.name }),
          ...(input.description === undefined ? {} : { description: input.description }),
          ...(input.definition === undefined
            ? {}
            : {
                definition: input.definition,
                compared_at: null,
                ...(await counted(input.definition)),
              }),
          version: before.version + 1,
          updated_at: deps.now(),
        })
        .where(eq(schema.segment.id, before.id))
        .returning();
      if (!row) throw new ApiError({ code: 'INTERNAL' });
      await audit(context, 'update', before, row);
      return present(row);
    }) satisfies OperationHandler<typeof segmentUpdate>,

    get: (async (input, context) =>
      present(await find(environmentOf(context).id, input.id))) satisfies OperationHandler<
      typeof segmentGet
    >,

    list: (async (input, context) => {
      const environment = environmentOf(context);
      const list = resolveList(input, {
        sortable: ['created_at'],
        defaultSort: [{ field: 'created_at', direction: 'desc' }],
      });
      const page = await pageIds(context, {
        op: 'segment.list',
        table: sql`segment`,
        list,
        columns: { id: sql`id`, created_at: sql`created_at` },
        where: sql`environment_id = ${environment.id}::uuid and archived_at is null`,
        filter: [],
      });
      const rows = page.ids.length
        ? await db.select().from(schema.segment).where(inArray(schema.segment.id, page.ids))
        : [];
      return { items: inOrder(page.ids, rows).map(present), page_info: page.page_info };
    }) satisfies OperationHandler<typeof segmentList>,

    delete: (async (input, context) => {
      const environment = environmentOf(context);
      const before = await find(environment.id, input.id, true);
      if ((await usage.startingAudienceIds(environment.id)).includes(before.id)) {
        throw new ApiError({ code: 'DEPENDENCY', details: { used_by: 'automation' } });
      }
      if (await audienceInUse(input.id)) {
        throw new ApiError({ code: 'DEPENDENCY', details: { used_by: 'broadcast' } });
      }
      await db
        .update(schema.segment)
        .set({ archived_at: deps.now(), updated_at: deps.now() })
        .where(eq(schema.segment.id, before.id));
      await audit(context, 'delete', before, null);
      return { id: input.id, deleted: true as const };
    }) satisfies OperationHandler<typeof segmentDelete>,

    preview: (async (input, context) => {
      environmentOf(context);
      const { members, count, reachableEmail } = await countDefinition(
        input.definition,
        deps.now(),
      );
      const size = context.principal.permissions.has('customers:read')
        ? (input.sample_size ?? 20)
        : 0;
      // A different few on each look, so the merchant sees more than the oldest customers.
      const picked = [...members]
        .map((id) => ({ id, order: Math.random() }))
        .sort((a, b) => a.order - b.order)
        .slice(0, size)
        .map((item) => item.id);
      const cards = await customerCards(picked);
      return {
        count,
        reachable: { email: reachableEmail },
        sample: cards.map((card) => ({
          customer_id: card.publicId,
          name: card.name,
          email_masked: maskAddress('email', card.email),
        })),
      };
    }) satisfies OperationHandler<typeof segmentPreview>,
  };
}
