import { ApiRequestError, callOperation, operationQueryOptions } from '@commerce/api-client';
import {
  customerAddressList,
  customerCreate,
  customerGet,
  customerList,
  draftOrderUpdate,
  type Address,
  type Customer,
  type DraftOrder,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import { Button, Dialog, Input, Select } from '../../../shared/ui';
import { draftMessages as m } from '../lib/draft-messages';
import { toInput, type DraftEditor } from './draft-cards';

const orUndefined = (value: string) => (value.trim() === '' ? undefined : value.trim());
const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

/** The customer on the draft, with their default addresses and phone where it has none (§12.6). */
function withCustomer(draft: DraftOrder, customer: Customer, version: number) {
  const shipping = draft.shipping_address === null ? customer.default_shipping_address : null;
  const billing = draft.billing_address === null ? customer.default_billing_address : null;
  return {
    id: draft.id,
    expected_version: version,
    customer_id: customer.id,
    ...(shipping ? { shipping_address: toInput(shipping) } : {}),
    ...(billing ? { billing_address: toInput(billing) } : {}),
    ...(draft.customer_phone === null && customer.phone ? { customer_phone: customer.phone } : {}),
  };
}

/** §12.6 "Create new customer": a quick create over the draft, then chosen on it. */
function NewCustomer({ editor, onClose }: { editor: DraftEditor; onClose: () => void }) {
  const t = useT();
  const { client, draft } = editor;
  const [values, setValues] = useState({
    email: draft.customer && !draft.customer.is_guest ? '' : (draft.customer_email ?? ''),
    first_name: '',
    last_name: '',
    phone: '',
  });
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const created = await callOperation(client, customerCreate, {
        email: values.email.trim(),
        first_name: orUndefined(values.first_name),
        last_name: orUndefined(values.last_name),
        phone: orUndefined(values.phone),
      });
      onClose();
      await editor.change((version) =>
        callOperation(client, draftOrderUpdate, withCustomer(draft, created, version)),
      );
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      title={t(m.customerPick.create)}
      footer={
        <Button
          variant="primary"
          disabled={busy || values.email.trim() === ''}
          onClick={() => {
            void save();
          }}
        >
          {t(m.customerPick.createSubmit)}
        </Button>
      }
    >
      <div className="flex flex-col gap-3 text-sm">
        {(['email', 'first_name', 'last_name', 'phone'] as const).map((field) => (
          <label key={field} className="flex flex-col gap-1">
            <span>{t(m.customerPick.fields[field])}</span>
            <Input
              type={field === 'email' ? 'email' : field === 'phone' ? 'tel' : 'text'}
              value={values[field]}
              onChange={(event) => {
                setValues({ ...values, [field]: event.target.value });
              }}
            />
          </label>
        ))}
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** Find a customer account (`customer.list`), create one, or remove it from the draft. */
function CustomerPick({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, canReadCustomers, canCreateCustomers, change } = editor;
  const [creating, setCreating] = useState(false);
  const customer = draft.customer && !draft.customer.is_guest ? draft.customer : null;
  const name = [customer?.first_name, customer?.last_name].filter(Boolean).join(' ');
  return (
    <div className="mb-3 flex flex-col gap-2">
      {customer ? (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="font-medium break-words">{name === '' ? customer.email : name}</p>
            {name !== '' && customer.email ? (
              <p className="text-muted-fg break-words">{customer.email}</p>
            ) : null}
          </div>
          {canWrite ? (
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0"
              disabled={busy}
              onClick={() => {
                void change((version) =>
                  callOperation(client, draftOrderUpdate, {
                    id: draft.id,
                    expected_version: version,
                    customer_id: null,
                  }),
                );
              }}
            >
              {t(m.customerPick.clear)}
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-muted-fg">{t(m.customerPick.guest)}</p>
      )}
      {canWrite && canReadCustomers ? (
        <EntityPicker
          label={t(m.customerPick.search)}
          placeholder={t(m.customerPick.search)}
          value={[]}
          queryKey={['draft-customer-picker']}
          disabled={busy}
          search={async (search) => {
            const page = await callOperation(client, customerList, { first: 20, search });
            return page.items.map((item) => ({
              id: item.id,
              label: [item.first_name, item.last_name].filter(Boolean).join(' ') || item.email,
              secondary: item.email,
            }));
          }}
          onChange={(picked) => {
            const chosen = picked[0];
            if (!chosen) return;
            void change(async (version) => {
              const account = await callOperation(client, customerGet, { id: chosen.id });
              return callOperation(client, draftOrderUpdate, withCustomer(draft, account, version));
            });
          }}
        />
      ) : null}
      {canWrite && canCreateCustomers ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            setCreating(true);
          }}
        >
          {t(m.customerPick.create)}
        </Button>
      ) : null}
      {creating ? (
        <NewCustomer
          editor={editor}
          onClose={() => {
            setCreating(false);
          }}
        />
      ) : null}
    </div>
  );
}

/** §12.6 Customer card: the account, and the email and phone of the order. */
export function DraftCustomer({ editor }: { editor: DraftEditor }) {
  const t = useT();
  const { client, draft, busy, canWrite, change } = editor;
  const [email, setEmail] = useState<string | null>(null);
  const [phone, setPhone] = useState<string | null>(null);
  const changes = {
    ...(email !== null && email.trim() !== (draft.customer_email ?? '')
      ? { customer_email: orNull(email) }
      : {}),
    ...(phone !== null && phone.trim() !== (draft.customer_phone ?? '')
      ? { customer_phone: orNull(phone) }
      : {}),
  };

  return (
    <section className="border-border rounded-lg border p-3 text-sm">
      <h2 className="mb-2 font-semibold">{t(m.customer.title)}</h2>
      <CustomerPick editor={editor} />
      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1">
          <span>{t(m.customer.email)}</span>
          <Input
            type="email"
            disabled={!canWrite || busy}
            value={email ?? draft.customer_email ?? ''}
            onChange={(event) => {
              setEmail(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1">
          <span>{t(m.customer.phone)}</span>
          <Input
            type="tel"
            disabled={!canWrite || busy}
            value={phone ?? draft.customer_phone ?? ''}
            onChange={(event) => {
              setPhone(event.target.value);
            }}
          />
        </label>
      </div>
      {canWrite && Object.keys(changes).length > 0 ? (
        <Button
          className="mt-2"
          size="sm"
          disabled={busy}
          onClick={() => {
            void change((version) =>
              callOperation(client, draftOrderUpdate, {
                id: draft.id,
                expected_version: version,
                ...changes,
              }),
            ).then((done) => {
              if (!done) return;
              setEmail(null);
              setPhone(null);
            });
          }}
        >
          {t(m.customer.save)}
        </Button>
      ) : null}
    </section>
  );
}

/** The address book of the draft's customer, to fill the address form from. */
export function AddressBook({
  editor,
  customerId,
  onPick,
}: {
  editor: DraftEditor;
  customerId: string;
  onPick: (address: Address) => void;
}) {
  const t = useT();
  const { data } = useQuery({
    ...operationQueryOptions(editor.client, customerAddressList, {
      customer_id: customerId,
      first: 100,
    }),
    retry: false,
  });
  const items = data?.items ?? [];
  if (items.length === 0) return null;
  return (
    <Select
      aria-label={t(m.address.saved)}
      placeholder={t(m.address.saved)}
      value=""
      options={items.map((item) => ({
        value: item.id,
        label: [
          item.label,
          [item.first_name, item.last_name].filter(Boolean).join(' '),
          item.street_address_1,
          item.city,
        ]
          .filter(Boolean)
          .join(', '),
      }))}
      onValueChange={(id) => {
        const address = items.find((item) => item.id === id);
        if (address) onPick(toInput(address));
      }}
    />
  );
}
