import { callOperation } from '@commerce/api-client';
import { giftCardBulkCreate, MAX_GIFT_CARD_BULK_SYNC } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DatePicker,
  Dialog,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { problemOf } from '../components/gift-card-dialogs';
import { Labeled, Section } from '../components/section';
import { giftCardMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/gift-cards/bulk');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const COUNT = /^\d{1,4}$/;

type Issued = { count: number; fileName: string; content: string };

function download(fileName: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  link.click();
  URL.revokeObjectURL(url);
}

/** §12.8 bulk issue: count, amount, expiry, status, tags; the codes are downloaded once. */
export function GiftCardBulkPage() {
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const currencies = [...new Set(dashboard.channels.map((channel) => channel.currency))].sort();
  const [currency, setCurrency] = useState(currencies[0] ?? '');
  const [count, setCount] = useState('10');
  const [amount, setAmount] = useState('');
  const [status, setStatus] = useState<'active' | 'deactivated'>('active');
  const [promotional, setPromotional] = useState(false);
  const [expires, setExpires] = useState('');
  const [tags, setTags] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);

  const countOk =
    COUNT.test(count) && Number(count) >= 1 && Number(count) <= MAX_GIFT_CARD_BULK_SYNC;
  const valid = currency !== '' && countOk && MONEY.test(amount) && Number(amount) > 0;

  const submit = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const tagList = tags
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== '');
      const made = await callOperation(client, giftCardBulkCreate, {
        count: Number(count),
        currency,
        balance: amount,
        status,
        is_promotional: promotional,
        ...(expires === '' ? {} : { expires_at: `${expires}T23:59:59.000Z` }),
        ...(tagList.length === 0 ? {} : { tags: tagList }),
      });
      setIssued({
        count: made.created_count,
        fileName: made.file_name,
        content: made.content,
      });
    } catch (error) {
      setProblem(problemOf(error, t(m.detail.actionFailed)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader
        title={t(m.bulkIssue.title)}
        actions={
          <Button
            variant="primary"
            disabled={!valid || busy}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.bulkIssue.submit)}
          </Button>
        }
      />
      <div className="flex max-w-3xl flex-col gap-4 p-6">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {currencies.length === 0 ? (
          <p role="alert" className="text-warn-fg text-sm">
            {t(m.create.noCurrency)}
          </p>
        ) : null}
        <Section title={t(m.sections.details)}>
          <div className="grid gap-4 sm:grid-cols-3">
            <Labeled
              id="gift-card-bulk-count"
              label={t(m.bulkIssue.count)}
              hint={t(m.bulkIssue.countHint, { max: MAX_GIFT_CARD_BULK_SYNC })}
            >
              <Input
                id="gift-card-bulk-count"
                inputMode="numeric"
                value={count}
                aria-invalid={!countOk}
                onChange={(event) => {
                  setCount(event.target.value.trim());
                }}
              />
            </Labeled>
            <Labeled id="gift-card-bulk-currency" label={t(m.fields.currency)}>
              <Select
                id="gift-card-bulk-currency"
                value={currency}
                onValueChange={setCurrency}
                options={currencies.map((value) => ({ value, label: value }))}
              />
            </Labeled>
            <Labeled id="gift-card-bulk-amount" label={t(m.fields.amount)}>
              <Input
                id="gift-card-bulk-amount"
                inputMode="decimal"
                value={amount}
                aria-invalid={amount !== '' && !MONEY.test(amount)}
                onChange={(event) => {
                  setAmount(event.target.value.replace(',', '.'));
                }}
              />
            </Labeled>
          </div>
          <RadioGroup
            value={status}
            onValueChange={(value) => {
              setStatus(value as 'active' | 'deactivated');
            }}
            aria-label={t(m.bulkIssue.status)}
          >
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="active" />
              {t(m.bulkIssue.active)}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="deactivated" />
              {t(m.bulkIssue.deactivated)}
            </label>
          </RadioGroup>
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={promotional} onCheckedChange={setPromotional} />
              {t(m.fields.promotional)}
            </label>
            <p className="text-muted-fg text-xs">{t(m.fields.promotionalHint)}</p>
          </div>
          <Labeled
            id="gift-card-bulk-expires"
            label={t(m.fields.expires)}
            hint={t(m.fields.expiresHint)}
          >
            <DatePicker id="gift-card-bulk-expires" value={expires} onChange={setExpires} />
          </Labeled>
          <Labeled id="gift-card-bulk-tags" label={t(m.fields.tags)} hint={t(m.fields.tagsHint)}>
            <Input
              id="gift-card-bulk-tags"
              value={tags}
              onChange={(event) => {
                setTags(event.target.value);
              }}
            />
          </Labeled>
        </Section>
      </div>
      <Dialog
        open={issued !== null}
        onOpenChange={() => undefined}
        title={t(m.bulkIssue.doneTitle, { count: issued?.count ?? 0 })}
        description={t(m.bulkIssue.doneBody)}
        footer={
          <>
            <Button
              variant="secondary"
              onClick={() => {
                void router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/gift-cards',
                  params,
                });
              }}
            >
              {t(m.bulkIssue.showCards)}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                if (issued !== null) download(issued.fileName, issued.content);
              }}
            >
              {t(m.bulkIssue.download)}
            </Button>
          </>
        }
      >
        {null}
      </Dialog>
    </>
  );
}
