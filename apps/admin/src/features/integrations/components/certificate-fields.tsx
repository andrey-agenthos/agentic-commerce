import { Controller, useWatch, type UseFormReturn } from 'react-hook-form';
import { useT } from '../../../shared/i18n';
import { Input, Select } from '../../../shared/ui';
import { fileToBase64, type ConnectionFormValues } from '../lib/form-values';
import { integrationsMessages as m } from '../lib/messages';

/** The certificate of a `certificate` connection: a PEM or PKCS#12 file and, for PKCS#12, its passphrase. */
export function CertificateFields({
  form,
  idPrefix,
  disabled = false,
}: {
  form: UseFormReturn<ConnectionFormValues>;
  idPrefix: string;
  disabled?: boolean;
}) {
  const t = useT();
  const format = useWatch({ control: form.control, name: 'certificate.format' });
  return (
    <>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-cert-format`} className="text-sm font-medium">
          {t(m.wizard.certificateFormat)}
        </label>
        <Controller
          control={form.control}
          name="certificate.format"
          render={({ field }) => (
            <Select
              id={`${idPrefix}-cert-format`}
              value={field.value}
              disabled={disabled}
              onValueChange={(value) => {
                field.onChange(value === 'pkcs12' ? 'pkcs12' : 'pem');
              }}
              options={[
                { value: 'pem', label: t(m.wizard.pem) },
                { value: 'pkcs12', label: t(m.wizard.pkcs12) },
              ]}
            />
          )}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label htmlFor={`${idPrefix}-cert-file`} className="text-sm font-medium">
          {t(m.wizard.certificate)}
        </label>
        <Input
          id={`${idPrefix}-cert-file`}
          type="file"
          disabled={disabled}
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (!file) return;
            void fileToBase64(file).then((data) => {
              form.setValue('certificate.data_base64', data, { shouldDirty: true });
            });
          }}
        />
      </div>
      {format === 'pkcs12' ? (
        <div className="flex flex-col gap-1">
          <label htmlFor={`${idPrefix}-cert-passphrase`} className="text-sm font-medium">
            {t(m.wizard.certificatePassphrase)}
          </label>
          <Input
            id={`${idPrefix}-cert-passphrase`}
            type="password"
            autoComplete="off"
            disabled={disabled}
            {...form.register('certificate.passphrase')}
          />
        </div>
      ) : null}
    </>
  );
}
