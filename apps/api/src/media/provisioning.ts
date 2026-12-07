import { randomBytes } from 'node:crypto';
import { db, schema, sql } from '@commerce/db';
import { SYSTEM_PRESETS } from '@commerce/media';
import { randomPathToken } from './rules.js';

/**
 * F09 provisioning of an environment (§5.3, §5.10), called by the F02 provider in the new
 * environment's scope. Idempotent: a second call changes nothing. Writes the `media_settings`
 * row with its defaults and the system folders (`System/Imports`, …) with their private defaults
 * (BR-F09-13), and the eleven system image presets (§8.3.4).
 */
export async function provisionMedia(): Promise<{
  settingsCreated: boolean;
  foldersCreated: number;
  presetsCreated: number;
}> {
  const environmentId = (
    await db.execute<{ id: string }>(sql`select current_setting('app.environment_id')::uuid as id`)
  ).rows[0]?.id;
  if (environmentId === undefined) throw new Error('provisionMedia needs an environment scope.');

  const inserted = await db
    .insert(schema.mediaSettings)
    .values({
      media_path_token: randomPathToken(randomBytes),
      // F09.7 swaps this reference for a KMS-backed secret and owns rotation; no secret lives here.
      signing_secret_ref: `secret://media-signing/${environmentId}/1`,
    })
    .onConflictDoNothing()
    .returning({ environment_id: schema.mediaSettings.environment_id });

  const existing = await db
    .select({ id: schema.assetFolder.id, system_key: schema.assetFolder.system_key })
    .from(schema.assetFolder)
    .where(sql`${schema.assetFolder.system_key} is not null`);
  const byKey = new Map(existing.map((row) => [row.system_key, row.id]));
  let created = 0;

  let rootId = byKey.get('system');
  if (rootId === undefined) {
    const [root] = await db
      .insert(schema.assetFolder)
      .values({
        name: schema.SYSTEM_FOLDER_ROOT_NAME,
        path_names: schema.SYSTEM_FOLDER_ROOT_NAME,
        is_system: true,
        system_key: 'system',
        default_visibility: 'private',
        created_by_type: 'system',
        updated_by_type: 'system',
      })
      .returning({ id: schema.assetFolder.id });
    rootId = root?.id;
    created += 1;
  }
  if (rootId === undefined) throw new Error('The System folder was not created.');

  for (const { key, name } of schema.SYSTEM_FOLDERS) {
    if (byKey.has(key)) continue;
    await db.insert(schema.assetFolder).values({
      name,
      parent_id: rootId,
      path_ids: [rootId],
      path_names: `${schema.SYSTEM_FOLDER_ROOT_NAME}/${name}`,
      depth: 1,
      is_system: true,
      system_key: key,
      // Uploads by apps follow the environment default; every other system folder is private.
      default_visibility: key === 'app_uploads' ? null : 'private',
      created_by_type: 'system',
      updated_by_type: 'system',
    });
    created += 1;
  }

  const seeded = await db
    .insert(schema.imageTransformPreset)
    .values(
      SYSTEM_PRESETS.map((preset, index) => ({
        name: preset.name,
        slug: preset.slug,
        params: preset.params,
        srcset_widths: preset.srcsetWidths === null ? null : [...preset.srcsetWidths],
        pregenerate: preset.pregenerate,
        ...(preset.allowOverrides === undefined
          ? {}
          : { allow_overrides: [...preset.allowOverrides] }),
        is_system: true,
        sort: index,
        created_by_type: 'system' as const,
        updated_by_type: 'system' as const,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: schema.imageTransformPreset.id });

  return {
    settingsCreated: inserted.length > 0,
    foldersCreated: created,
    presetsCreated: seeded.length,
  };
}
