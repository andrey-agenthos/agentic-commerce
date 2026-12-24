import { ApiRequestError, callOperation } from '@commerce/api-client';
import { storeSettingsUpdate, type StoreSettings } from '@commerce/contracts';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useForm, type Resolver } from 'react-hook-form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { useToast } from '../../../shared/ui';
import { storeSettingsQuery } from '../api/queries';
import { toFormValues, toPayload } from '../lib/fields';
import { settingsMessages } from '../lib/messages';
import { getPath } from '../lib/paths';
import type { SectionDef } from '../lib/sections';
import { useSettingsPage } from './use-settings-page';

/** The state of one settings screen: the values of its fields, how they are saved, and what failed. */
export function useSectionForm(def: SectionDef) {
  const t = useT();
  const { show } = useToast();
  const { api } = useRouter().options.context;
  const { settings, environmentId, canWrite } = useSettingsPage();
  const queryClient = useQueryClient();
  const [rootError, setRootError] = useState<MessageDescriptor | null>(null);

  const keys = Object.fromEntries(
    def.fields.map((field) => [field.name.split('.')[0] as string, true as const]),
  );
  const schema = storeSettingsUpdate.input.pick(keys as never);
  const toInput = (values: unknown) => {
    const payload = toPayload(def.fields, values);
    return def.finalize ? def.finalize(payload, settings) : payload;
  };
  const resolver: Resolver = (values, context, options) =>
    (zodResolver(schema as never) as unknown as Resolver)(toInput(values), context, options);

  const { handleSubmit, reset, setError, control, formState } = useForm({
    defaultValues: toFormValues(def.fields, settings),
    resolver,
  });
  const { errors, isDirty } = formState;

  const save = useMutation({
    mutationFn: (input: Record<string, unknown>) =>
      callOperation({ ...api, environmentId }, storeSettingsUpdate, {
        ...input,
        expected_version: settings.version,
      }),
    onSuccess: (data: StoreSettings) => {
      queryClient.setQueryData(storeSettingsQuery(api, environmentId).queryKey, data);
      reset(toFormValues(def.fields, data));
      setRootError(null);
      show({ message: t(settingsMessages.actions.saved) });
    },
    // The API's field errors go on the fields (FE-63); anything else is shown for the page.
    onError: (error) => {
      if (!(error instanceof ApiRequestError)) {
        setRootError(settingsMessages.actions.failed);
        return;
      }
      if (error.code === 'CONFLICT') {
        setRootError(settingsMessages.actions.conflict);
        return;
      }
      const known = (error.body?.errors ?? []).filter((item) =>
        def.fields.some((field) => field.name === item.field),
      );
      for (const item of known) {
        setError(item.field as string, { type: 'server', message: item.message });
      }
      setRootError(known.length > 0 ? null : settingsMessages.actions.failed);
    },
  });

  /** The text under a field: the API's words, or the field's own for a value that does not fit. */
  const errorOf = (name: string): string | undefined => {
    const error = getPath(errors, name) as { type?: unknown; message?: unknown } | undefined;
    if (typeof error?.message !== 'string') return undefined;
    if (error.type === 'server') return error.message;
    const field = def.fields.find((item) => item.name === name);
    return t(field?.invalid ?? settingsMessages.actions.invalid);
  };

  return {
    def,
    settings,
    environmentId,
    client: { ...api, environmentId },
    canWrite,
    control,
    errorOf,
    errorCount: def.fields.filter((field) => errorOf(field.name) !== undefined).length,
    dirty: isDirty,
    saving: save.isPending,
    error: rootError ? t(rootError) : null,
    submit: () => {
      setRootError(null);
      void handleSubmit((values) => save.mutateAsync(values).catch(() => undefined))();
    },
    discard: () => {
      reset(toFormValues(def.fields, settings));
      setRootError(null);
    },
  };
}

export type SectionFormState = ReturnType<typeof useSectionForm>;
