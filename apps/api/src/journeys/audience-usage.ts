// What F19.5 asks of the automations: which audiences live automations start from, so that only
// those are compared every day for `segment.entered`.
import { db, sql } from '@commerce/db';

/** The `segment_id` of every active automation's trigger, in the current environment. */
export async function startingAudienceIds(): Promise<string[]> {
  const found = await db.execute<{ id: string }>(sql`
    select distinct v.trigger_config ->> 'segment_id' as id
      from journey j join journey_version v on v.id = j.active_version_id
     where j.status = 'active' and v.trigger_config ->> 'type' = 'segment_entered'`);
  return found.rows.map((row) => row.id);
}
