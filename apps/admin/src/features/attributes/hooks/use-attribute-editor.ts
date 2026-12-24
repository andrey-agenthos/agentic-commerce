import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeGet, attributeList, attributeUpdate, type Attribute } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { checkEntries, useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { attributeQuery } from '../api/queries';
import { SLUG, toValues, updatePayload, type AttributeValues } from '../lib/attribute-form';
import { attributesMessages as m } from '../lib/messages';

/** The form of an attribute, saved with `expected_version` (F06 §12.3): its page and its dialog. */
export function useAttributeEditor({
  client,
  environmentId,
  attribute,
  onSaved,
}: {
  client: ApiClientOptions;
  environmentId: string;
  attribute: Attribute;
  onSaved?: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const slugEditable = attribute.assigned_type_count === 0;
  const fetchLatest = () => callOperation(client, attributeGet, { id: attribute.id });
  const keep = (latest: Attribute) => {
    queryClient.setQueryData(attributeQuery(client, environmentId, latest.id).queryKey, latest);
    void queryClient.invalidateQueries({ queryKey: [attributeList.name] });
  };
  const detail = useDetailForm<AttributeValues, Attribute>({
    resource: attribute,
    toValues,
    schema: attributeUpdate.input,
    toPayload: (values) => ({
      ...updatePayload(values, attribute, { slugEditable }),
      id: attribute.id,
    }),
    validate: (values) => {
      const issues: { name: string; message: string }[] = [];
      if (values.name.trim() === '')
        issues.push({ name: 'name', message: t(m.errors.nameRequired) });
      if (slugEditable && !SLUG.test(values.slug)) {
        issues.push({ name: 'slug', message: t(m.errors.slugFormat) });
      }
      const min = Number(values.config['min_values'] ?? values.config['min_length'] ?? '');
      const max = Number(values.config['max_values'] ?? values.config['max_length'] ?? '');
      if (
        Number.isFinite(min) &&
        Number.isFinite(max) &&
        values.config['min_values'] !== undefined &&
        min > max
      ) {
        issues.push({ name: 'config.min_values', message: t(m.errors.minMax) });
      }
      for (const field of ['metadata', 'private_metadata'] as const) {
        checkEntries(values[field]).rows.forEach((problem, index) => {
          if (problem)
            issues.push({ name: `${field}.${String(index)}.key`, message: t(m.errors.saveFailed) });
        });
      }
      return issues;
    },
    fetchLatest,
    rowKeys: { metadata: 'key', private_metadata: 'key' },
    onSaved: (saved) => {
      keep(saved);
      onSaved?.();
    },
    save: ({ values, expectedVersion }) =>
      callOperation(client, attributeUpdate, {
        ...updatePayload(values, attribute, { slugEditable }),
        id: attribute.id,
        expected_version: expectedVersion,
      }),
  });
  return {
    ...detail,
    /** After a value change: its new version is the base of the next save, typed input stays. */
    reload: async () => {
      const latest = await fetchLatest();
      keep(latest);
      detail.adopt(latest);
    },
  };
}
