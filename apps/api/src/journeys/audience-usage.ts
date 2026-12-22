// What F19.5 asks of the automations: which audiences live automations start from, so that only
// those are compared every day for `segment.entered`.
import { decodePublicId } from '@commerce/contracts';
import { db, sql } from '@commerce/db';

/** The audience (raw uuid) of every active automation's trigger, in the current environment. */
export async function startingAudienceIds(): Promise<string[]> {
  const found = await db.execute<{ id: string }>(sql`
    select distinct v.trigger_config ->> 'segment_id' as id
      from journey j join journey_version v on v.id = j.active_version_id
     where j.status = 'active' and v.trigger_config ->> 'type' = 'segment_entered'`);
  return found.rows.flatMap((row) => decodePublicId('seg', row.id) ?? []);
}
