import { callOperation } from '@commerce/api-client';
import { giftCardCreate } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { dashboardContextQuery } from '../../dashboard';
import { useFormat, useT } from '../../../shared/i18n';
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
  Textarea,
} from '../../../shared/ui';
import { Labeled, Section } from '../components/section';
import { RevealedCode, problemOf } from '../components/gift-card-dialogs';
import { giftCardMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/gift-cards/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const MONEY = /^\d{1,15}(\.\d{1,4})?$/;
const QUICK_AMOUNTS = ['50', '100', '200'] as const;
const NORMALIZED = /[^A-Za-z0-9]/g;
const MIN_CUSTOM = 10;

type Issued = { id: string; code: string; pin: string | null };
type Delivery = 'now' | 'schedule' | 'none';
/** A scheduled card goes out at 08:00 (browser time) of the chosen day. */
const SEND_HOUR = 'T08:00:00';

/** §12.10 issue form: amount, code, PIN, promotional flag, expiry, customer and recipient. */
export function GiftCardIssuePage() {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const currencies = [...new Set(dashboard.channels.map((channel) => channel.currency))].sort();
  const [currency, setCurrency] = useState(currencies[0] ?? '');
  const [amount, setAmount] = useState('');
  const [codeMode, setCodeMode] = useState<'generate' | 'custom'>('generate');
  const [code, setCode] = useState('');
  const [requirePin, setRequirePin] = useState(false);
  const [promotional, setPromotional] = useState(false);
  const [expires, setExpires] = useState('');
  const [email, setEmail] = useState('');
  const [recipientName, setRecipientName] = useState('');
  const [recipientEmail, setRecipientEmail] = useState('');
  const [sender, setSender] = useState('');
  const [message, setMessage] = useState('');
  const [delivery, setDelivery] = useState<Delivery>('now');
  const [sendOn, setSendOn] = useState('');
  const [tags, setTags] = useState('');
  const [note, setNote] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [issued, setIssued] = useState<Issued | null>(null);

  const customOk = codeMode === 'generate' || code.replace(NORMALIZED, '').length >= MIN_CUSTOM;
  const scheduleOk = delivery !== 'schedule' || recipientEmail.trim() === '' || sendOn !== '';
  const valid =
    currency !== '' && MONEY.test(amount) && Number(amount) > 0 && customOk && scheduleOk;
  const text = (value: string) => (value.trim() === '' ? null : value.trim());

  const submit = async () => {
    setProblem(null);
    setBusy(true);
    try {
      const tagList = tags
        .split(',')
        .map((tag) => tag.trim())
        .filter((tag) => tag !== '');
      const created = await callOperation(client, giftCardCreate, {
        currency,
        initial_balance: amount,
        is_promotional: promotional,
        source: 'manual',
        require_pin: requirePin,
        ...(codeMode === 'custom' ? { code: code.trim() } : {}),
        ...(expires === '' ? {} : { expires_at: `${expires}T23:59:59.000Z` }),
        issued_to_email: text(email),
        recipient_name: text(recipientName),
        recipient_email: text(recipientEmail),
        sender_name: text(sender),
        personal_message: text(message),
        send_now: delivery === 'now',
        ...(delivery === 'schedule' && sendOn !== ''
          ? { send_at: new Date(`${sendOn}${SEND_HOUR}`).toISOString() }
          : {}),
        note: text(note),
        ...(tagList.length === 0 ? {} : { tags: tagList }),
      });
      setIssued({ id: created.id, code: created.code, pin: created.pin });
    } catch (error) {
      setProblem(problemOf(error, t(m.detail.actionFailed)));
    } finally {
      setBusy(false);
    }
  };

  const field = (
    id: string,
    label: string,
    value: string,
    set: (value: string) => void,
    type: 'text' | 'email' = 'text',
  ) => (
    <Labeled id={id} label={label}>
      <Input
        id={id}
        type={type}
        value={value}
        onChange={(event) => {
          set(event.target.value);
        }}
      />
    </Labeled>
  );

  return (
    <>
      <PageHeader
        title={t(m.create.title)}
        actions={
          <Button
            variant="primary"
            disabled={!valid || busy}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.create.submit)}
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
          <div className="grid gap-4 sm:grid-cols-2">
            <Labeled id="gift-card-currency" label={t(m.fields.currency)}>
              <Select
                id="gift-card-currency"
                value={currency}
                onValueChange={setCurrency}
                options={currencies.map((value) => ({ value, label: value }))}
              />
            </Labeled>
            <Labeled id="gift-card-amount" label={t(m.fields.amount)}>
              <Input
                id="gift-card-amount"
                inputMode="decimal"
                value={amount}
                aria-invalid={amount !== '' && !MONEY.test(amount)}
                onChange={(event) => {
                  setAmount(event.target.value.replace(',', '.'));
                }}
              />
              <span className="flex gap-2">
                {QUICK_AMOUNTS.map((value) => (
                  <Button
                    key={value}
                    size="sm"
                    variant="secondary"
                    onClick={() => {
                      setAmount(value);
                    }}
                  >
                    {currency === '' ? value : format.money(value, currency)}
                  </Button>
                ))}
              </span>
            </Labeled>
          </div>
          <RadioGroup
            value={codeMode}
            onValueChange={(value) => {
              setCodeMode(value as 'generate' | 'custom');
            }}
            aria-label={t(m.fields.code)}
          >
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="generate" />
              {t(m.fields.codeGenerate)}
            </label>
            <label className="flex items-center gap-2 text-sm">
              <RadioGroupItem value="custom" />
              {t(m.fields.codeCustom)}
            </label>
          </RadioGroup>
          {codeMode === 'custom' ? (
            <Labeled id="gift-card-code" label={t(m.fields.code)} hint={t(m.fields.codeHint)}>
              <Input
                id="gift-card-code"
                value={code}
                maxLength={100}
                aria-invalid={code !== '' && !customOk}
                onChange={(event) => {
                  setCode(event.target.value);
                }}
              />
            </Labeled>
          ) : null}
          <label className="flex items-center gap-2 text-sm">
            <Switch checked={requirePin} onCheckedChange={setRequirePin} />
            {t(m.fields.requirePin)}
          </label>
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={promotional} onCheckedChange={setPromotional} />
              {t(m.fields.promotional)}
            </label>
            <p className="text-muted-fg text-xs">{t(m.fields.promotionalHint)}</p>
          </div>
          <Labeled
            id="gift-card-expires"
            label={t(m.fields.expires)}
            hint={t(m.fields.expiresHint)}
          >
            <DatePicker id="gift-card-expires" value={expires} onChange={setExpires} />
          </Labeled>
        </Section>
        <Section title={t(m.sections.recipient)}>
          <div className="grid gap-4 sm:grid-cols-2">
            {field('gift-card-email', t(m.fields.email), email, setEmail, 'email')}
            {field('gift-card-sender', t(m.fields.sender), sender, setSender)}
            {field(
              'gift-card-recipient-name',
              t(m.fields.recipientName),
              recipientName,
              setRecipientName,
            )}
            {field(
              'gift-card-recipient-email',
              t(m.fields.recipientEmail),
              recipientEmail,
              setRecipientEmail,
              'email',
            )}
          </div>
          <Labeled id="gift-card-message" label={t(m.fields.message)}>
            <Textarea
              id="gift-card-message"
              maxLength={500}
              value={message}
              onChange={(event) => {
                setMessage(event.target.value);
              }}
            />
          </Labeled>
          {recipientEmail.trim() === '' ? null : (
            <div className="flex flex-col gap-2">
              <RadioGroup
                value={delivery}
                onValueChange={(value) => {
                  setDelivery(value as Delivery);
                }}
                className="flex-row gap-4"
                aria-label={t(m.delivery.choice)}
              >
                {(['now', 'schedule', 'none'] as const).map((value) => (
                  <label key={value} className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value={value} />
                    {t(m.delivery.choices[value])}
                  </label>
                ))}
              </RadioGroup>
              {delivery === 'schedule' ? (
                <Labeled
                  id="gift-card-send-on"
                  label={t(m.fields.sendAt)}
                  hint={t(m.delivery.scheduleHint)}
                >
                  <DatePicker id="gift-card-send-on" value={sendOn} onChange={setSendOn} />
                </Labeled>
              ) : null}
            </div>
          )}
          <Labeled id="gift-card-tags" label={t(m.fields.tags)} hint={t(m.fields.tagsHint)}>
            <Input
              id="gift-card-tags"
              value={tags}
              onChange={(event) => {
                setTags(event.target.value);
              }}
            />
          </Labeled>
          <Labeled id="gift-card-note" label={t(m.fields.note)}>
            <Textarea
              id="gift-card-note"
              maxLength={2000}
              value={note}
              onChange={(event) => {
                setNote(event.target.value);
              }}
            />
          </Labeled>
        </Section>
      </div>
      <Dialog
        open={issued !== null}
        onOpenChange={() => undefined}
        title={t(m.create.issuedTitle)}
        description={t(m.create.issuedBody)}
        footer={
          <Button
            variant="primary"
            onClick={() => {
              if (issued === null) return;
              void router.navigate({
                to: '/$orgSlug/$storeSlug/$envSlug/gift-cards/$giftCardId',
                params: { ...params, giftCardId: issued.id },
              });
            }}
          >
            {t(m.create.open)}
          </Button>
        }
      >
        {issued === null ? null : (
          <div className="flex flex-col gap-2">
            <RevealedCode code={issued.code} onExpire={() => undefined} />
            {issued.pin === null ? null : (
              <p className="num text-sm">
                {t(m.create.pin)}
                <span className="ml-2 font-mono">{issued.pin}</span>
              </p>
            )}
          </div>
        )}
      </Dialog>
    </>
  );
}
