import {
  addressValidate,
  countryGet,
  countryList,
  type Address,
  type CountryWithSubdivisionsSchema,
} from '@commerce/contracts';
import { callOperation, operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { z } from 'zod';
import { useT, type MessageDescriptor } from '../i18n';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Select } from '../ui/select';
import {
  addressFieldOrder,
  lastAddressField,
  postalCodeMatches,
  type AddressFieldCode,
} from './address-fields';
import { addressNameMessages, inputMessages } from './messages';

type AddressFormProps = {
  api: ApiClientOptions;
  value: Address;
  onChange: (value: Address) => void;
  /** Channel context: only these countries are offered. */
  countries?: readonly string[];
  /** Business address: shows the VAT ID field. */
  b2b?: boolean;
  channelId?: string;
  disabled?: boolean;
};

const LABELS: Record<AddressFieldCode, MessageDescriptor> = {
  first_name: inputMessages.addressFirstName,
  last_name: inputMessages.addressLastName,
  company_name: inputMessages.addressCompany,
  street_address_1: inputMessages.addressStreet1,
  street_address_2: inputMessages.addressStreet2,
  city: inputMessages.addressStreet1,
  city_area: inputMessages.addressCityArea,
  postal_code: inputMessages.addressStreet1,
  country_area: inputMessages.addressStreet1,
  phone: inputMessages.addressPhone,
  vat_id: inputMessages.addressVatId,
};

const SPACE = ' ';
const REQUIRED_MARK = ' *';

/** A country code as its flag emoji (regional indicator pair). */
function flag(code: string): string {
  return code
    .toUpperCase()
    .split('')
    .map((char) => String.fromCodePoint(0x1f1e6 + char.charCodeAt(0) - 65))
    .join('');
}

/**
 * The address value object as a form (F25 12.11, F05 §9.4): country first, then the fields in the
 * country's order and with its labels; postal code checked on blur against the country's regex;
 * `address.validate` runs when the last field loses focus and offers the normalized address.
 */
export function AddressForm({
  api,
  value,
  onChange,
  countries,
  b2b = false,
  channelId,
  disabled = false,
}: AddressFormProps) {
  const t = useT();
  const baseId = useId();
  const list = useQuery(operationQueryOptions(api, countryList, {}));
  const detail = useQuery({
    ...operationQueryOptions(api, countryGet, { id: value.country }),
    enabled: value.country !== '',
  });
  const [postalError, setPostalError] = useState(false);
  const validate = useMutation({
    mutationFn: (address: Address) =>
      callOperation(api, addressValidate, {
        address,
        ...(channelId ? { channel_id: channelId } : {}),
      }),
  });

  const available = (list.data?.items ?? []).filter(
    (country) => country.is_active && (countries === undefined || countries.includes(country.code)),
  );
  const country: z.infer<typeof CountryWithSubdivisionsSchema> | undefined = detail.data;
  const order = country ? addressFieldOrder(country, { b2b }) : [];
  const last = lastAddressField(order);

  const named = (code: string) => {
    const message = addressNameMessages[code];
    return message ? t(message) : code;
  };

  function label(field: AddressFieldCode): string {
    if (country) {
      if (field === 'postal_code') return named(country.postal_code_label);
      if (field === 'country_area') return named(country.subdivision_label);
      if (field === 'city') return named(country.city_label);
    }
    return t(LABELS[field]);
  }

  function set(field: AddressFieldCode, text: string) {
    onChange({ ...value, [field]: text, validation_status: 'unvalidated' });
  }

  function checkAll() {
    if (country === undefined) return;
    validate.mutate(value);
  }

  const suggestion = validate.data?.normalized;
  const differs =
    suggestion !== undefined &&
    suggestion !== null &&
    (['postal_code', 'country_area', 'city', 'street_address_1'] as const).some(
      (field) => (suggestion[field] ?? '') !== (value[field] ?? ''),
    );

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <label htmlFor={`${baseId}-country`} className="text-sm font-medium">
          {t(inputMessages.addressCountry)}
        </label>
        <Select
          id={`${baseId}-country`}
          disabled={disabled}
          value={value.country}
          onValueChange={(next) => {
            setPostalError(false);
            validate.reset();
            onChange({ country: next, validation_status: 'unvalidated' });
          }}
          options={[
            { value: '', label: t(inputMessages.addressSelect) },
            ...available.map((item) => ({
              value: item.code,
              label: flag(item.code) + SPACE + item.name,
            })),
          ]}
        />
      </div>
      {order.map((field) => {
        const id = `${baseId}-${field}`;
        const required = country?.required_fields.includes(field) ?? false;
        const text = value[field] ?? '';
        const errorId = `${id}-error`;
        const serverError = validate.data?.errors.find((error) => error.field === field);
        const postalBad = field === 'postal_code' && postalError;
        const example = country?.postal_code_examples[0] ?? '';
        return (
          <div key={field} className="flex flex-col gap-1">
            <label htmlFor={id} className="text-sm font-medium">
              {label(field)}
              {required ? <span aria-hidden="true">{REQUIRED_MARK}</span> : null}
            </label>
            {field === 'country_area' && country && country.subdivisions.length > 0 ? (
              <Select
                id={id}
                disabled={disabled}
                required={required}
                {...(field === last ? { onBlur: checkAll } : {})}
                value={text}
                onValueChange={(next) => {
                  set(field, next);
                }}
                options={[
                  { value: '', label: t(inputMessages.addressSelect) },
                  ...country.subdivisions.map((subdivision) => ({
                    value: subdivision.code,
                    label: subdivision.name,
                  })),
                ]}
              />
            ) : (
              <Input
                id={id}
                disabled={disabled}
                required={required}
                autoComplete="off"
                type={field === 'phone' ? 'tel' : 'text'}
                value={text}
                placeholder={field === 'postal_code' ? example : undefined}
                aria-invalid={postalBad || serverError ? true : undefined}
                aria-describedby={postalBad || serverError ? errorId : undefined}
                onChange={(event) => {
                  set(field, event.target.value);
                  if (field === 'postal_code') setPostalError(false);
                }}
                onBlur={() => {
                  if (field === 'postal_code' && country) {
                    setPostalError(!postalCodeMatches(country.postal_code_regex, text));
                  }
                  if (field === last) checkAll();
                }}
              />
            )}
            {postalBad ? (
              <p id={errorId} role="alert" className="text-bad-fg text-xs">
                {t(inputMessages.addressPostalHint, { label: label(field), example })}
              </p>
            ) : null}
            {serverError && !postalBad ? (
              <p id={errorId} role="alert" className="text-bad-fg text-xs">
                {t(inputMessages.addressRequired, { field: label(field) })}
              </p>
            ) : null}
          </div>
        );
      })}
      {differs ? (
        <div
          role="status"
          className="bg-subtle border-border flex items-center gap-2 rounded-md border p-2 text-sm"
        >
          <span className="flex-1">
            {t(inputMessages.addressSuggestion, {
              address: [suggestion.postal_code, suggestion.city].filter(Boolean).join(' '),
            })}
          </span>
          <Button
            size="sm"
            onClick={() => {
              onChange({ ...suggestion, validation_status: 'valid' });
              validate.reset();
            }}
          >
            {t(inputMessages.addressUseSuggestion)}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
