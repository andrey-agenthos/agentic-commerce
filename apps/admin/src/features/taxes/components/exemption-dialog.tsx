import { callOperation } from '@commerce/api-client';
import {
  TAX_EXEMPTION_KINDS,
  TAX_EXEMPTION_REASONS,
  TAX_EXEMPTION_SUBJECTS,
  taxExemptionCreate,
  taxExemptionUpdate,
  type TaxExemption,
} from '@commerce/contracts';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { useId, useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { AssetPicker, CountrySelect, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Combobox,
  DatePicker,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Textarea,
  useToast,
} from '../../../shared/ui';
import {
  certificateQuery,
  countriesQuery,
  countryQuery,
  taxClassesQuery,
  type Client,
} from '../api/queries';
import { problemText } from '../lib/errors';
import { exemptionMessages as m } from '../lib/exemption-messages';
import { taxMessages } from '../lib/messages';
import { CodesField } from './codes-field';
import { SubjectPicker } from './subject-picker';

type Form = {
  subject_type: TaxExemption['subject_type'];
  subject: PickerOption | null;
  kind: TaxExemption['kind'];
  reason: TaxExemption['reason'];
  reason_note: string;
  certificate_number: string;
  certificate_asset_id: string | null;
  issuing_country: string;
  issuing_subdivision: string;
  countries: string[];
  subdivisions: string[];
  tax_class_ids: string[];
  applies_to_shipping: boolean;
  valid_from: string;
  valid_until: string;
};

const formOf = (row: TaxExemption | null, customer: PickerOption | undefined): Form => ({
  subject_type: row?.subject_type ?? 'customer',
  subject: customer ?? null,
  kind: row?.kind ?? 'exempt',
  reason: row?.reason ?? 'resale',
  reason_note: row?.reason_note ?? '',
  certificate_number: row?.certificate_number ?? '',
  certificate_asset_id: row?.certificate_asset_id ?? null,
  issuing_country: row?.issuing_country ?? '',
  issuing_subdivision: row?.issuing_subdivision ?? '',
  countries: row?.countries ?? [],
  subdivisions: row?.subdivisions ?? [],
  tax_class_ids: row?.tax_class_ids ?? [],
  applies_to_shipping: row?.applies_to_shipping ?? true,
  valid_from: row?.valid_from ?? '',
  valid_until: row?.valid_until ?? '',
});

const orNull = (value: string) => (value.trim() === '' ? null : value.trim());

function Labeled({
  id,
  label,
  hint,
  children,
}: {
  id: string;
  label: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="font-medium">
        {label}
      </label>
      {children}
      {hint === undefined ? null : (
        <p id={`${id}-hint`} className="text-muted-fg text-xs">
          {hint}
        </p>
      )}
    </div>
  );
}

/** §12.5 the exemption of a customer or a group: who, why, the certificate, where and how long. */
export function ExemptionDialog({
  client,
  exemption,
  customer,
  onClose,
  onSaved,
}: {
  client: Client;
  /** Null creates one. */
  exemption: TaxExemption | null;
  /** Creating from the page of a customer: the exemption is theirs. */
  customer?: PickerOption;
  onClose: () => void;
  onSaved: (row: TaxExemption) => void;
}) {
  const t = useT();
  const id = useId();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [form, setForm] = useState(() => formOf(exemption, customer));
  const [picking, setPicking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const set = (patch: Partial<Form>) => {
    setForm((current) => ({ ...current, ...patch }));
  };

  const countries = useQuery(countriesQuery(client)).data?.items ?? [];
  const classes = useQuery(taxClassesQuery(client, client.environmentId)).data?.items ?? [];
  const chosen = useQueries({
    queries: [...new Set([...form.countries, form.issuing_country])]
      .filter((code) => code !== '')
      .map((code) => countryQuery(client, code)),
  }).flatMap((query) => (query.data ? [query.data] : []));
  const regionsOf = (codes: readonly string[]) =>
    chosen
      .filter((country) => codes.includes(country.code))
      .flatMap((country) =>
        country.subdivisions.map((region) => ({
          value: region.code,
          label: codes.length > 1 ? `${region.name} (${country.code})` : region.name,
        })),
      );
  const regions = regionsOf(form.countries);
  const issuingRegions = regionsOf([form.issuing_country]);
  const certificate = useQuery({
    ...certificateQuery(client, form.certificate_asset_id ?? ''),
    enabled: form.certificate_asset_id !== null,
  }).data;

  const ready =
    (exemption !== null || form.subject !== null) &&
    (form.reason !== 'other' || form.reason_note.trim() !== '');

  const save = async () => {
    setBusy(true);
    setProblem(null);
    const fields = {
      kind: form.kind,
      reason: form.reason,
      reason_note: orNull(form.reason_note),
      certificate_number: orNull(form.certificate_number),
      certificate_asset_id: form.certificate_asset_id,
      issuing_country: orNull(form.issuing_country),
      issuing_subdivision: orNull(form.issuing_subdivision),
      countries: form.countries,
      subdivisions: form.subdivisions,
      tax_class_ids: form.tax_class_ids,
      applies_to_shipping: form.applies_to_shipping,
      ...(form.valid_from === '' ? {} : { valid_from: form.valid_from }),
      valid_until: orNull(form.valid_until),
    };
    try {
      const row =
        exemption === null
          ? await callOperation(client, taxExemptionCreate, {
              ...fields,
              subject_type: form.subject_type,
              ...(form.subject_type === 'customer'
                ? { customer_id: form.subject?.id ?? '' }
                : { customer_group_id: form.subject?.id ?? '' }),
            })
          : await callOperation(client, taxExemptionUpdate, {
              ...fields,
              id: exemption.id,
              expected_version: exemption.version,
            });
      await queryClient.invalidateQueries();
      toast.show({ message: t(exemption === null ? m.form.created : m.form.saved) });
      onSaved(row);
    } catch (error) {
      setProblem(problemText(error, t(taxMessages.failed)));
      setBusy(false);
    }
  };

  return (
    <>
      <Dialog
        open
        variant="large"
        onOpenChange={(open) => {
          if (!open) onClose();
        }}
        title={t(exemption === null ? m.form.createTitle : m.form.editTitle)}
        footer={
          <>
            <Button onClick={onClose}>{t(m.form.cancel)}</Button>
            <Button variant="primary" disabled={busy || !ready} onClick={() => void save()}>
              {t(m.form.save)}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-4 text-sm">
          {exemption === null && customer === undefined ? (
            <div className="flex flex-col gap-2">
              <span id={`${id}-who`} className="font-medium">
                {t(m.columns.subject)}
              </span>
              <RadioGroup
                aria-labelledby={`${id}-who`}
                className="flex-row gap-4"
                value={form.subject_type}
                onValueChange={(value) => {
                  set({ subject_type: value as Form['subject_type'], subject: null });
                }}
              >
                {TAX_EXEMPTION_SUBJECTS.map((type) => (
                  <div key={type} className="flex items-center gap-2">
                    <RadioGroupItem id={`${id}-${type}`} value={type} />
                    <label htmlFor={`${id}-${type}`}>{t(m.subjects[type])}</label>
                  </div>
                ))}
              </RadioGroup>
              <SubjectPicker
                client={client}
                type={form.subject_type}
                value={form.subject}
                onChange={(subject) => {
                  set({ subject });
                }}
              />
            </div>
          ) : null}
          <div className="grid gap-4 sm:grid-cols-2">
            <Labeled id={`${id}-kind`} label={t(m.columns.kind)} hint={t(m.form.kindHint)}>
              <Select
                id={`${id}-kind`}
                aria-describedby={`${id}-kind-hint`}
                value={form.kind}
                onValueChange={(value) => {
                  set({ kind: value as Form['kind'] });
                }}
                options={TAX_EXEMPTION_KINDS.map((kind) => ({
                  value: kind,
                  label: t(m.kinds[kind]),
                }))}
              />
            </Labeled>
            <Labeled id={`${id}-reason`} label={t(m.columns.reason)}>
              <Select
                id={`${id}-reason`}
                value={form.reason}
                onValueChange={(value) => {
                  set({ reason: value as Form['reason'] });
                }}
                options={TAX_EXEMPTION_REASONS.map((reason) => ({
                  value: reason,
                  label: t(m.reasons[reason]),
                }))}
              />
            </Labeled>
          </div>
          <Labeled id={`${id}-note`} label={t(m.detail.note)} hint={t(m.form.noteHint)}>
            <Textarea
              id={`${id}-note`}
              rows={2}
              maxLength={500}
              aria-describedby={`${id}-note-hint`}
              value={form.reason_note}
              onChange={(event) => {
                set({ reason_note: event.target.value });
              }}
            />
          </Labeled>
          <div className="grid gap-4 sm:grid-cols-2">
            <Labeled id={`${id}-number`} label={t(m.columns.certificate)}>
              <Input
                id={`${id}-number`}
                maxLength={64}
                value={form.certificate_number}
                onChange={(event) => {
                  set({ certificate_number: event.target.value });
                }}
              />
            </Labeled>
            <div className="flex flex-col gap-1">
              <span className="font-medium">{t(m.form.file)}</span>
              <div className="flex min-h-8 flex-wrap items-center gap-2">
                {form.certificate_asset_id === null ? null : (
                  <span className="min-w-0 truncate">
                    {certificate?.name ?? form.certificate_asset_id}
                  </span>
                )}
                <Button
                  onClick={() => {
                    setPicking(true);
                  }}
                >
                  {t(form.certificate_asset_id === null ? m.form.chooseFile : m.form.changeFile)}
                </Button>
                {form.certificate_asset_id === null ? null : (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      set({ certificate_asset_id: null });
                    }}
                  >
                    {t(m.form.removeFile)}
                  </Button>
                )}
              </div>
              <p className="text-muted-fg text-xs">{t(m.form.fileHint)}</p>
            </div>
            <Labeled id={`${id}-issuer`} label={t(m.form.issuingCountry)}>
              <CountrySelect
                api={client}
                id={`${id}-issuer`}
                label={t(m.form.issuingCountry)}
                value={form.issuing_country}
                onChange={(value) => {
                  set({ issuing_country: value, issuing_subdivision: '' });
                }}
              />
            </Labeled>
            {issuingRegions.length === 0 ? null : (
              <Labeled id={`${id}-issuer-region`} label={t(m.form.issuingRegion)}>
                <Combobox
                  id={`${id}-issuer-region`}
                  label={t(m.form.issuingRegion)}
                  options={issuingRegions}
                  value={form.issuing_subdivision === '' ? [] : [form.issuing_subdivision]}
                  emptyLabel={t(m.form.noMatch)}
                  onChange={(value) => {
                    set({ issuing_subdivision: value[0] ?? '' });
                  }}
                />
              </Labeled>
            )}
          </div>
          <CodesField
            id={`${id}-countries`}
            label={t(m.form.countries)}
            hint={t(m.form.countriesHint)}
            options={countries.map((country) => ({ value: country.code, label: country.name }))}
            value={form.countries}
            onChange={(value) => {
              set({
                countries: value,
                subdivisions: form.subdivisions.filter((code) => value.includes(code.slice(0, 2))),
              });
            }}
          />
          {regions.length === 0 ? null : (
            <CodesField
              id={`${id}-regions`}
              label={t(m.form.regions)}
              hint={t(m.form.regionsHint)}
              options={regions}
              value={form.subdivisions}
              onChange={(value) => {
                set({ subdivisions: value });
              }}
            />
          )}
          <CodesField
            id={`${id}-classes`}
            label={t(m.form.classes)}
            hint={t(m.form.classesHint)}
            options={classes.map((row) => ({ value: row.id, label: row.name }))}
            value={form.tax_class_ids}
            onChange={(value) => {
              set({ tax_class_ids: value });
            }}
          />
          <div className="flex items-center gap-2">
            <Checkbox
              id={`${id}-shipping`}
              checked={form.applies_to_shipping}
              onCheckedChange={(checked) => {
                set({ applies_to_shipping: checked });
              }}
            />
            <label htmlFor={`${id}-shipping`}>{t(m.form.shipping)}</label>
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            <Labeled id={`${id}-from`} label={t(m.form.from)}>
              <DatePicker
                id={`${id}-from`}
                value={form.valid_from}
                onChange={(value) => {
                  set({ valid_from: value });
                }}
              />
            </Labeled>
            <Labeled id={`${id}-until`} label={t(m.form.until)} hint={t(m.form.untilHint)}>
              <div className="flex gap-2">
                <DatePicker
                  id={`${id}-until`}
                  aria-describedby={`${id}-until-hint`}
                  value={form.valid_until}
                  onChange={(value) => {
                    set({ valid_until: value });
                  }}
                />
                {form.valid_until === '' ? null : (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      set({ valid_until: '' });
                    }}
                  >
                    {t(m.form.clear)}
                  </Button>
                )}
              </div>
            </Labeled>
          </div>
          {problem === null ? null : (
            <p role="alert" className="text-bad-fg">
              {problem}
            </p>
          )}
        </div>
      </Dialog>
      <AssetPicker
        api={client}
        open={picking}
        onOpenChange={setPicking}
        acceptKinds={['image', 'document']}
        visibility="private"
        onConfirm={(assets) => {
          set({ certificate_asset_id: assets[0]?.id ?? null });
        }}
      />
    </>
  );
}
