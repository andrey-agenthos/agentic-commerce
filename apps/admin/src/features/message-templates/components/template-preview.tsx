import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  TEMPLATE_FIXTURE_VALUES,
  templatePreview,
  templateTestSend,
  type TemplateRender,
} from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import { builderMessages as b } from '../lib/builder-messages';
import { templatesMessages as m } from '../lib/messages';

type Fixture = (typeof TEMPLATE_FIXTURE_VALUES)[number];

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  templateId: string;
  locale: string;
};

/** A common phone width. */
const PHONE_WIDTH = 375;

const problemOf = (error: unknown): string | undefined =>
  error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;

/** F19 §12.13 Preview mode: renders the draft with a sample data set, Liquid errors inline. */
export function TemplatePreview({
  client,
  environmentId,
  templateId,
  locale,
  visual = false,
}: Props & { visual?: boolean }) {
  const t = useT();
  const format = useFormat();
  // A visual email is usually about a cart, so it starts with the sample that has one.
  const [fixture, setFixture] = useState<Fixture>(visual ? 'sample_checkout' : 'generic');
  const [device, setDevice] = useState<'phone' | 'desktop'>('desktop');
  const [problem, setProblem] = useState<string | null>(null);
  const render = useMutation({
    mutationFn: () =>
      callOperation({ ...client, environmentId }, templatePreview, {
        id: templateId,
        locale,
        fixture_key: fixture,
      }),
    onMutate: () => {
      setProblem(null);
    },
    onError: (error: unknown) => {
      setProblem(problemOf(error) ?? t(m.failed));
    },
  });
  const result: TemplateRender | undefined = render.data;

  return (
    <section className="border-border bg-panel flex flex-col gap-3 rounded-lg border p-4">
      <h2 className="text-sm font-medium">{t(m.preview.title)}</h2>
      <p className="text-muted-fg text-xs">{t(b.preview.saveFirst)}</p>
      <div className="flex gap-1">
        {(['desktop', 'phone'] as const).map((value) => (
          <Button
            key={value}
            size="sm"
            variant={device === value ? 'primary' : 'secondary'}
            aria-pressed={device === value}
            onClick={() => {
              setDevice(value);
            }}
          >
            {t(b.preview[value])}
          </Button>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Select
          aria-label={t(m.preview.data)}
          value={fixture}
          onValueChange={(value) => {
            setFixture(TEMPLATE_FIXTURE_VALUES.find((key) => key === value) ?? 'generic');
          }}
          options={TEMPLATE_FIXTURE_VALUES.map((value) => ({
            value,
            label: t(m.preview.fixture[value]),
          }))}
        />
        <Button
          disabled={render.isPending}
          onClick={() => {
            render.mutate();
          }}
        >
          {t(m.preview.render)}
        </Button>
      </div>
      {problem !== null ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {result ? (
        <div className="flex flex-col gap-2 text-sm">
          {result.subject !== null ? (
            <p className="font-medium">{t(m.preview.subject, { subject: result.subject })}</p>
          ) : null}
          {result.html !== null ? (
            <iframe
              title={t(m.preview.frame)}
              sandbox=""
              srcDoc={result.html}
              className="border-border mx-auto h-[36rem] w-full rounded border bg-white"
              style={device === 'phone' ? { maxWidth: PHONE_WIDTH } : undefined}
            />
          ) : (
            <pre className="bg-subtle num overflow-auto rounded p-3 text-xs whitespace-pre-wrap">
              {result.content ? JSON.stringify(result.content, null, 2) : (result.text ?? '')}
            </pre>
          )}
          {result.sms_segments ? (
            <p className="text-muted-fg num text-xs">
              {t(m.editor.segments, {
                count: result.sms_segments.characters,
                segments: result.sms_segments.segments,
                encoding: result.sms_segments.encoding,
              })}
            </p>
          ) : (
            <p className="text-muted-fg num text-xs">
              {t(m.preview.size, { size: format.number(result.size_bytes / 1024) })}
            </p>
          )}
        </div>
      ) : null}
    </section>
  );
}

type TestProps = Props & { onClose: () => void };

/** F19 §9.7 `template.test_send` dialog. */
export function TestSendDialog({ client, environmentId, templateId, locale, onClose }: TestProps) {
  const t = useT();
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit } = useForm<{ recipients: string }>({
    defaultValues: { recipients: '' },
  });
  const send = useMutation({
    mutationFn: (recipients: string[]) =>
      callOperation({ ...client, environmentId }, templateTestSend, {
        id: templateId,
        locale,
        recipients,
      }),
    onMutate: () => {
      setProblem(null);
    },
    onError: (error: unknown) => {
      setProblem(problemOf(error) ?? t(m.failed));
    },
  });

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.test.title)}
    >
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          void handleSubmit((values) => {
            const recipients = values.recipients
              .split(',')
              .map((value) => value.trim())
              .filter(Boolean)
              .slice(0, 10);
            if (recipients.length > 0) send.mutate(recipients);
          })(event);
        }}
      >
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.test.recipients)}
          <Input required {...register('recipients')} />
          <span className="text-muted-fg text-xs">{t(m.test.recipientsHint)}</span>
        </label>
        {send.data ? (
          <ul className="flex flex-col gap-1 text-sm">
            {send.data.items.map((item) => (
              <li key={item.recipient}>
                {item.status === 'sent'
                  ? t(m.test.sent, { recipient: item.recipient })
                  : t(m.test.failedTo, {
                      recipient: item.recipient,
                      error: item.error?.message ?? '',
                    })}
              </li>
            ))}
          </ul>
        ) : null}
        <div className="flex justify-end">
          <Button type="submit" variant="primary" disabled={send.isPending}>
            {t(m.test.send)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
