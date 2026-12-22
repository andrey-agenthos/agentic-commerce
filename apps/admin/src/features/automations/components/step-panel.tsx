import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  SETTING_TEXTS,
  templateTestSend,
  type ConditionGroup,
  type Duration,
  type JourneyNode,
} from '@commerce/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { Link, useParams } from '@tanstack/react-router';
import { useState } from 'react';
import { subscriptionTopicsQuery } from '../../messaging-settings';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select } from '../../../shared/ui';
import { discountsQuery, emailsQuery } from '../api/queries';
import { environmentParams } from '../lib/params';
import { editorMessages as m } from '../lib/editor-messages';
import { failureOf } from '../lib/errors';
import { CheckRules } from './check-rules';

export type EditorContext = {
  client: ApiClientOptions;
  environmentId: string;
  currencies: readonly string[];
  languages: readonly string[];
  technical: boolean;
  disabled: boolean;
  discounts: boolean;
  sendTest: boolean;
};

type Props = {
  node: JourneyNode;
  context: EditorContext;
  onConfig: (config: Record<string, unknown>) => void;
  onRemove: () => void;
};

const SEPARATOR = ' · ';

const text = (value: unknown) => (typeof value === 'string' ? value : '');

/** The settings of the selected step, in a side panel. */
export function StepPanel({ node, context, onConfig, onRemove }: Props) {
  const t = useT();
  return (
    <div className="flex flex-col gap-4 text-sm">
      {context.technical ? (
        <p className="num text-muted-fg text-xs">{[node.id, node.type].join(SEPARATOR)}</p>
      ) : null}
      {node.type === 'send_email' ? (
        <EmailStep node={node} context={context} onConfig={onConfig} />
      ) : null}
      {node.type === 'delay' ? (
        <WaitStep node={node} context={context} onConfig={onConfig} />
      ) : null}
      {node.type === 'condition' ? (
        <CheckRules
          client={context.client}
          environmentId={context.environmentId}
          currencies={context.currencies}
          languages={context.languages}
          disabled={context.disabled}
          value={node.config['conditions'] as ConditionGroup | undefined}
          onSave={(conditions) => {
            onConfig({ ...node.config, conditions });
          }}
        />
      ) : null}
      {node.type === 'issue_coupon' ? (
        <CodeStep node={node} context={context} onConfig={onConfig} />
      ) : null}
      {context.disabled ? null : (
        <Button variant="danger-outline" className="self-start" onClick={onRemove}>
          {t(m.removeStep)}
        </Button>
      )}
    </div>
  );
}

type StepProps = Pick<Props, 'node' | 'context' | 'onConfig'>;

function EmailStep({ node, context, onConfig }: StepProps) {
  const t = useT();
  const params = useParams({ strict: false, select: environmentParams });
  const emails = useQuery(emailsQuery(context.client, context.environmentId));
  const topics = useQuery(subscriptionTopicsQuery(context.client, context.environmentId));
  const templateId = text(node.config['template_id']);
  const topicId = text(node.config['topic_id']);
  // The one already chosen stays listed even when it is not finished, so it can be seen.
  const options = (emails.data?.items ?? [])
    .filter((item) => item.id === templateId || item.published !== null)
    .map((item) => ({ value: item.id, label: item.name }));
  return (
    <>
      <div className="flex flex-col gap-1">
        <span>{t(m.email)}</span>
        <Select
          aria-label={t(m.email)}
          placeholder={t(m.chooseEmail)}
          value={templateId}
          disabled={context.disabled}
          onValueChange={(value) => {
            onConfig({ ...node.config, template_id: value });
          }}
          options={options}
        />
        {templateId ? (
          <Link
            to="/$orgSlug/$storeSlug/$envSlug/templates/$templateId"
            params={{ ...params, templateId }}
            className="underline underline-offset-4"
          >
            {t(m.editEmail)}
          </Link>
        ) : (
          <Link
            to="/$orgSlug/$storeSlug/$envSlug/templates"
            params={params}
            search={{ tab: 'email' }}
            className="underline underline-offset-4"
          >
            {t(m.newEmail)}
          </Link>
        )}
      </div>
      <div className="flex flex-col gap-1">
        <span>{t(typeOfEmail)}</span>
        <Select
          aria-label={t(typeOfEmail)}
          value={topicId}
          disabled={context.disabled}
          onValueChange={(value) => {
            onConfig({ ...node.config, topic_id: value });
          }}
          options={(topics.data?.items ?? []).map((item) => ({ value: item.id, label: item.name }))}
        />
      </div>
      {templateId && context.sendTest ? (
        <TestEmail key={templateId} templateId={templateId} context={context} />
      ) : null}
    </>
  );
}

const typeOfEmail = SETTING_TEXTS.type_of_email;

function TestEmail({ templateId, context }: { templateId: string; context: EditorContext }) {
  const t = useT();
  const [address, setAddress] = useState('');
  const send = useMutation({
    mutationFn: () =>
      callOperation({ ...context.client, environmentId: context.environmentId }, templateTestSend, {
        id: templateId,
        recipients: [address.trim()],
        fixture_key: 'sample_checkout',
      }),
  });
  return (
    <form
      className="border-border flex flex-col gap-2 border-t pt-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (address.trim() !== '') send.mutate();
      }}
    >
      <label className="flex flex-col gap-1">
        {t(m.testAddress)}
        <Input
          type="email"
          required
          value={address}
          onChange={(event) => {
            setAddress(event.target.value);
            send.reset();
          }}
        />
      </label>
      <p className="text-muted-fg text-xs">{t(m.testHint)}</p>
      {send.isError ? (
        <p role="alert" className="text-bad-fg">
          {failureOf(send.error).message ?? t(m.failed)}
        </p>
      ) : null}
      {send.isSuccess ? (
        <p role="status" className="text-ok-fg">
          {t(m.testSent)}
        </p>
      ) : null}
      <Button type="submit" className="self-start" disabled={send.isPending}>
        {t(m.testSend)}
      </Button>
    </form>
  );
}

const UNITS = ['minute', 'hour', 'day', 'week'] as const;

function WaitStep({ node, context, onConfig }: StepProps) {
  const t = useT();
  const duration = node.config['duration'] as Duration | undefined;
  const [amount, setAmount] = useState(String(duration?.amount ?? 1));
  const [unit, setUnit] = useState<Duration['unit']>(duration?.unit ?? 'day');
  const value = Number(amount);
  const valid = Number.isInteger(value) && value >= 1 && value <= 100_000;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) onConfig({ mode: 'duration', duration: { amount: value, unit } });
      }}
    >
      <label className="flex flex-col gap-1">
        {t(m.amount)}
        <Input
          type="number"
          min={1}
          className="num w-32!"
          disabled={context.disabled}
          aria-invalid={valid ? undefined : true}
          value={amount}
          onChange={(event) => {
            setAmount(event.target.value);
          }}
        />
      </label>
      <div className="flex flex-col gap-1">
        <span>{t(m.unitLabel)}</span>
        <Select
          aria-label={t(m.unitLabel)}
          className="w-40!"
          disabled={context.disabled}
          value={unit}
          onValueChange={(next) => {
            setUnit(UNITS.find((name) => name === next) ?? 'day');
          }}
          options={UNITS.map((name) => ({ value: name, label: t(m.unit[name]) }))}
        />
      </div>
      {context.disabled ? null : (
        <Button type="submit" variant="primary" className="self-start" disabled={!valid}>
          {t(m.apply)}
        </Button>
      )}
    </form>
  );
}

function CodeStep({ node, context, onConfig }: StepProps) {
  const t = useT();
  const discounts = useQuery({
    ...discountsQuery(context.client, context.environmentId),
    enabled: context.discounts,
  });
  const [voucher, setVoucher] = useState(text(node.config['voucher_id']));
  const [validity, setValidity] = useState(String(Number(node.config['validity_days'] ?? 7)));
  const between = node.config['min_days_between_codes'];
  const [gap, setGap] = useState(typeof between === 'number' ? String(between) : '');
  const days = Number(validity);
  const valid = voucher !== '' && Number.isInteger(days) && days >= 1 && days <= 730;
  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (!valid) return;
        onConfig({
          voucher_id: voucher,
          validity_days: days,
          ...(gap === '' ? {} : { min_days_between_codes: Number(gap) }),
        });
      }}
    >
      <div className="flex flex-col gap-1">
        <span>{t(m.discount)}</span>
        <Select
          aria-label={t(m.discount)}
          placeholder={t(m.chooseDiscount)}
          disabled={context.disabled}
          value={voucher}
          onValueChange={setVoucher}
          options={(discounts.data?.items ?? [])
            .filter(
              (item) =>
                item.id === voucher ||
                (item.status === 'active' && item.personal_code_settings !== null),
            )
            .map((item) => ({ value: item.id, label: item.name }))}
        />
      </div>
      <label className="flex flex-col gap-1">
        {t(m.validity)}
        <Input
          type="number"
          min={1}
          max={730}
          className="num w-32!"
          disabled={context.disabled}
          value={validity}
          onChange={(event) => {
            setValidity(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1">
        {t(m.between)}
        <Input
          type="number"
          min={1}
          max={730}
          className="num w-32!"
          disabled={context.disabled}
          value={gap}
          onChange={(event) => {
            setGap(event.target.value);
          }}
        />
      </label>
      {context.disabled ? null : (
        <Button type="submit" variant="primary" className="self-start" disabled={!valid}>
          {t(m.apply)}
        </Button>
      )}
    </form>
  );
}
