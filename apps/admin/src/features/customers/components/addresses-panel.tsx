import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  customerAddressCreate,
  customerAddressDelete,
  customerAddressSetDefault,
  customerAddressUpdate,
  type CustomerAddress,
} from '@commerce/contracts';
import { useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Dialog, StatusBadge, inputClass } from '../../../shared/ui';
import { customerAddressesQuery } from '../api/queries';
import { customersMessages as m } from '../lib/messages';

type Values = {
  label: string;
  street_address_1: string;
  street_address_2: string;
  city: string;
  postal_code: string;
  country: string;
};

type Props = {
  client: ApiClientOptions & { environmentId: string };
  customerId: string;
  canWrite: boolean;
};

const clean = (value: string) => (value.trim() === '' ? null : value.trim());

function AddressForm({
  address,
  client,
  customerId,
  onDone,
}: {
  address: CustomerAddress | null;
  client: Props['client'];
  customerId: string;
  onDone: () => void;
}) {
  const t = useT();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const { register, handleSubmit, formState } = useForm<Values>({
    defaultValues: {
      label: address?.label ?? '',
      street_address_1: address?.street_address_1 ?? '',
      street_address_2: address?.street_address_2 ?? '',
      city: address?.city ?? '',
      postal_code: address?.postal_code ?? '',
      country: address?.country ?? '',
    },
  });

  const submit = handleSubmit(async (values) => {
    setProblem(null);
    const fields = {
      label: clean(values.label),
      street_address_1: values.street_address_1.trim(),
      street_address_2: clean(values.street_address_2),
      city: values.city.trim(),
      postal_code: clean(values.postal_code),
      country: values.country.trim().toUpperCase(),
    };
    try {
      if (address)
        await callOperation(client, customerAddressUpdate, { id: address.id, ...fields });
      else
        await callOperation(client, customerAddressCreate, { customer_id: customerId, ...fields });
      await queryClient.invalidateQueries();
      onDone();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.field ? `${first.field}: ${first.message}` : t(m.addresses.failed));
    }
  });

  const field = (id: keyof Values, label: string, required = false) => (
    <div className="flex flex-col gap-1">
      <label htmlFor={`address-${id}`} className="text-sm font-medium">
        {label}
      </label>
      <input
        id={`address-${id}`}
        type="text"
        className={inputClass}
        {...register(id, { required })}
      />
    </div>
  );

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        void submit(event);
      }}
    >
      {problem ? (
        <p role="alert" className="text-bad-fg text-sm">
          {problem}
        </p>
      ) : null}
      {field('label', t(m.addresses.label))}
      {field('street_address_1', t(m.addresses.street), true)}
      {field('street_address_2', t(m.addresses.street2))}
      <div className="grid grid-cols-2 gap-3">
        {field('city', t(m.addresses.city), true)}
        {field('postal_code', t(m.addresses.postalCode))}
      </div>
      {field('country', t(m.addresses.country), true)}
      <div className="flex gap-2">
        <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
          {t(m.addresses.save)}
        </Button>
        <Button type="button" onClick={onDone}>
          {t(m.addresses.cancel)}
        </Button>
      </div>
    </form>
  );
}

export function AddressesPanel({ client, customerId, canWrite }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const { data } = useSuspenseQuery(
    customerAddressesQuery(client, client.environmentId, customerId),
  );
  const [editing, setEditing] = useState<CustomerAddress | 'new' | null>(null);
  const [deleting, setDeleting] = useState<CustomerAddress | null>(null);

  const refresh = () => queryClient.invalidateQueries();
  const makeDefault = async (address: CustomerAddress, type: 'billing' | 'shipping') => {
    await callOperation(client, customerAddressSetDefault, {
      customer_id: customerId,
      address_id: address.id,
      type,
    });
    await refresh();
  };

  return (
    <section className="flex flex-col gap-3">
      {canWrite ? (
        <div>
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            {t(m.addresses.add)}
          </Button>
        </div>
      ) : null}
      {data.items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.addresses.empty)}</p>
      ) : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {data.items.map((address) => (
          <li key={address.id} className="border-border flex flex-col gap-2 rounded-lg border p-3">
            <div className="flex flex-wrap gap-1">
              {address.label ? <StatusBadge tone="neutral">{address.label}</StatusBadge> : null}
              {address.is_default_billing ? (
                <StatusBadge tone="info">{t(m.addresses.billing)}</StatusBadge>
              ) : null}
              {address.is_default_shipping ? (
                <StatusBadge tone="info">{t(m.addresses.shipping)}</StatusBadge>
              ) : null}
            </div>
            <address className="text-sm not-italic">
              {[address.street_address_1, address.street_address_2].filter(Boolean).join(', ')}
              <br />
              {[
                [address.postal_code, address.city].filter(Boolean).join(' '),
                address.country,
              ].join(', ')}
            </address>
            {canWrite ? (
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  onClick={() => {
                    setEditing(address);
                  }}
                >
                  {t(m.addresses.edit)}
                </Button>
                {address.is_default_billing ? null : (
                  <Button
                    size="sm"
                    onClick={() => {
                      void makeDefault(address, 'billing');
                    }}
                  >
                    {t(m.addresses.makeBilling)}
                  </Button>
                )}
                {address.is_default_shipping ? null : (
                  <Button
                    size="sm"
                    onClick={() => {
                      void makeDefault(address, 'shipping');
                    }}
                  >
                    {t(m.addresses.makeShipping)}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    setDeleting(address);
                  }}
                >
                  {t(m.addresses.delete)}
                </Button>
              </div>
            ) : null}
          </li>
        ))}
      </ul>
      <Dialog
        open={editing !== null}
        onOpenChange={(open) => {
          if (!open) setEditing(null);
        }}
        title={t(editing === 'new' || editing === null ? m.addresses.add : m.addresses.edit)}
      >
        {editing === null ? null : (
          <AddressForm
            address={editing === 'new' ? null : editing}
            client={client}
            customerId={customerId}
            onDone={() => {
              setEditing(null);
            }}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => {
          if (!open) setDeleting(null);
        }}
        title={t(m.addresses.deleteTitle)}
        body={t(m.addresses.deleteBody)}
        confirmLabel={t(m.addresses.delete)}
        destructive
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target)
            void callOperation(client, customerAddressDelete, { id: target.id }).then(refresh);
        }}
      />
    </section>
  );
}
