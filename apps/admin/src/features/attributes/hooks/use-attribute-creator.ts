import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { attributeCreate } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { checkEntries, useDetailForm } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { isHex } from '../../../shared/ui';
import { SLUG } from '../lib/attribute-form';
import {
  blankValues,
  createPayload,
  draftField,
  sentDrafts,
  type CreateValues,
} from '../lib/create-form';
import type { AttributeKind, InputType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

export const MAX_DRAFTS = 1000;

/** What the form is about: nothing yet (id ''), then the created attribute. */
type Draft = { id: string; version: number; values: CreateValues };

/** The create page: one form, one `attribute.create` with the values in it (F06 §12.2). */
export function useAttributeCreator({
  client,
  kind,
  type,
}: {
  client: ApiClientOptions;
  kind: AttributeKind;
  type: InputType;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [resource] = useState<Draft>(() => ({
    id: '',
    version: 0,
    values: blankValues(kind, type),
  }));

  const valueIssues = (values: CreateValues) => {
    const issues: { name: string; message: string }[] = [];
    const seen = new Set<string>();
    sentDrafts(values).forEach(({ draft, index }, position) => {
      const name = draft.name.trim();
      const key = name.toLowerCase();
      const at = `values.${String(index)}`;
      if (position >= MAX_DRAFTS) {
        if (position === MAX_DRAFTS) {
          issues.push({ name: `${at}.name`, message: t(m.drafts.tooMany) });
        }
        return;
      }
      if (name === '') issues.push({ name: `${at}.name`, message: t(m.errors.nameRequired) });
      else if (seen.has(key)) {
        issues.push({ name: `${at}.name`, message: t(m.drafts.duplicate) });
      }
      if (values.input_type === 'swatch' && !isHex(draft.swatch_hex)) {
        issues.push({ name: `${at}.swatch_hex`, message: t(m.drafts.colorRequired) });
      }
      seen.add(key);
    });
    return issues;
  };

  return useDetailForm<CreateValues, Draft>({
    resource,
    toValues: (draft) => draft.values,
    schema: attributeCreate.input,
    toPayload: createPayload,
    validate: (values) => {
      const issues: { name: string; message: string }[] = [];
      if (values.name.trim() === '')
        issues.push({ name: 'name', message: t(m.errors.nameRequired) });
      // A name without a Latin or Cyrillic letter gives no slug; the API then makes one.
      if (values.slug !== '' && !SLUG.test(values.slug)) {
        issues.push({ name: 'slug', message: t(m.errors.slugFormat) });
      }
      if (values.input_type === 'numeric' && values.unit_system !== 'none') {
        if (values.unit_system === 'custom') {
          if (values.unit_label.trim() === '') {
            issues.push({ name: 'unit_label', message: t(m.errors.unitLabelRequired) });
          }
        } else if (values.unit === '') {
          issues.push({ name: 'unit', message: t(m.errors.unitRequired) });
        }
      }
      issues.push(...valueIssues(values));
      for (const field of ['metadata', 'private_metadata'] as const) {
        checkEntries(values[field]).rows.forEach((problem, index) => {
          if (problem)
            issues.push({ name: `${field}.${String(index)}.key`, message: t(m.errors.saveFailed) });
        });
      }
      return issues;
    },
    onSaved: () => {
      void queryClient.invalidateQueries({ queryKey: ['attribute.list'] });
    },
    save: async ({ values, idempotencyKey }) => {
      try {
        const created = await callOperation(
          { ...client, headers: { ...client.headers, 'Idempotency-Key': idempotencyKey } },
          attributeCreate,
          createPayload(values),
        );
        return { id: created.id, version: created.version, values };
      } catch (error) {
        if (!(error instanceof ApiRequestError) || error.body === null) throw error;
        throw new ApiRequestError(
          error.status,
          {
            ...error.body,
            errors: error.body.errors.map((item) =>
              item.field ? { ...item, field: draftField(item.field, values) } : item,
            ),
          },
          error.requestId,
        );
      }
    },
  });
}
