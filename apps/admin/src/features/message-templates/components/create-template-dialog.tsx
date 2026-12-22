import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { templateCreate } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { Controller, useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import type { TemplateTab } from '../api/queries';
import { newBlock } from '../lib/blocks';
import { builderMessages as b } from '../lib/builder-messages';
import { templatesMessages as m } from '../lib/messages';

type Values = {
  key: string;
  name: string;
  kind: 'message' | 'layout' | 'snippet';
  category: 'marketing' | 'transactional';
  editor: 'visual' | 'code';
};

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  tab: TemplateTab;
  onClose: () => void;
  onCreated: (id: string) => void;
  /** The environment's default content language. */
  defaultLocale: string;
  /** The code editor is offered only with *Show technical details*. */
  technical: boolean;
};

/** F19 §9.7 `template.create` dialog: a message of the tab's channel, or a layout or snippet. */
export function CreateTemplateDialog({
  client,
  environmentId,
  tab,
  onClose,
  onCreated,
  defaultLocale,
  technical,
}: Props) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  const layouts = tab === 'layouts';
  const { control, register, handleSubmit } = useForm<Values>({
    defaultValues: {
      key: '',
      name: '',
      kind: layouts ? 'layout' : 'message',
      category: 'marketing',
      editor: 'visual',
    },
  });
  const email = !layouts && tab === 'email';
  const create = useMutation({
    mutationFn: (values: Values) =>
      callOperation({ ...client, environmentId }, templateCreate, {
        key: values.key.trim(),
        name: values.name.trim(),
        channel: layouts ? 'email' : tab,
        kind: layouts ? values.kind : 'message',
        ...(layouts ? {} : { category: values.category }),
        ...(email ? { editor: values.editor } : {}),
        // A new visual email starts with its footer, which marketing email cannot do without.
        ...(email && values.editor === 'visual'
          ? {
              default_locale: defaultLocale,
              contents: {
                [defaultLocale]: {
                  subject: '',
                  preheader: null,
                  text: null,
                  body: { type: 'visual', blocks: [newBlock('footer', t, 'b1')] },
                },
              },
            }
          : {}),
      }),
    onSuccess: (created) => {
      onCreated(created.id);
    },
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.create.title)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          setProblem(null);
          void handleSubmit((values) => {
            create.mutate(values);
          })(event);
        }}
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.create.name)}
          <Input required maxLength={120} {...register('name')} />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.create.key)}
          <Input
            className="num"
            required
            maxLength={100}
            pattern="[a-z0-9][a-z0-9_\-]*"
            {...register('key')}
          />
          <span className="text-muted-fg text-xs">{t(m.create.keyHint)}</span>
        </label>
        {layouts ? (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.create.kind)}</span>
            <Controller
              control={control}
              name="kind"
              render={({ field }) => (
                <Select
                  aria-label={t(m.create.kind)}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={(['layout', 'snippet'] as const).map((value) => ({
                    value,
                    label: t(m.kind[value]),
                  }))}
                />
              )}
            />
          </div>
        ) : (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(m.create.category)}</span>
            <Controller
              control={control}
              name="category"
              render={({ field }) => (
                <Select
                  aria-label={t(m.create.category)}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={(['marketing', 'transactional'] as const).map((value) => ({
                    value,
                    label: t(m.category[value]),
                  }))}
                />
              )}
            />
          </div>
        )}
        {email && technical ? (
          <div className="flex flex-col gap-1 text-sm">
            <span>{t(b.create.how)}</span>
            <Controller
              control={control}
              name="editor"
              render={({ field }) => (
                <Select
                  aria-label={t(b.create.how)}
                  value={field.value}
                  onValueChange={field.onChange}
                  options={(['visual', 'code'] as const).map((value) => ({
                    value,
                    label: t(b.create[value]),
                  }))}
                />
              )}
            />
          </div>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={create.isPending}>
            {t(m.create.submit)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
