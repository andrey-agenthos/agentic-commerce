import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeGet, attributeUpdate, type Attribute } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { checkEntries, useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { attributeQuery } from '../api/queries';
import { toValues, updatePayload, type AttributeValues } from '../lib/attribute-form';
import { attributesMessages as m } from '../lib/messages';

/** The General and Metadata tabs of an attribute: one form saved with `expected_version` (F06 §12.3). */
export function useAttributeEditor({
  client,
  environmentId,
  attribute,
}: {
  client: ApiClientOptions;
  environmentId: string;
  attribute: Attribute;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const slugEditable = attribute.assigned_type_count === 0;
  return useDetailForm<AttributeValues, Attribute>({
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
      if (slugEditable && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(values.slug)) {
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
    fetchLatest: () => callOperation(client, attributeGet, { id: attribute.id }),
    rowKeys: { metadata: 'key', private_metadata: 'key' },
    onSaved: (saved) => {
      queryClient.setQueryData(attributeQuery(client, environmentId, saved.id).queryKey, saved);
      void queryClient.invalidateQueries({ queryKey: ['attribute.list'] });
    },
    save: ({ values, expectedVersion }) =>
      callOperation(client, attributeUpdate, {
        ...updatePayload(values, attribute, { slugEditable }),
        id: attribute.id,
        expected_version: expectedVersion,
      }),
  });
}
