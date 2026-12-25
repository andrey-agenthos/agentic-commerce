import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  SEO_AUDIT_CODES,
  seoSettingsUpdate,
  type SeoAuditCode,
  type SeoSettings,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Select, Switch, useToast } from '../../../shared/ui';
import { seoSettingsQuery } from '../api/queries';
import { contentMessages } from '../lib/messages';

const m = contentMessages.audit;
const DEFAULT_TIME = '03:00';
const HOURS = Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, '0')}:00`);

/** F21 §8.9.1: the nightly audit and the checks it makes. Limits set through the API are kept. */
export function SeoAuditSettingsDialog({
  settings,
  client,
  environmentId,
  timeZone,
  onClose,
}: {
  settings: SeoSettings;
  client: ApiClientOptions;
  environmentId: string;
  timeZone: string;
  onClose: () => void;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const { schedule } = settings.audit_config;
  const [nightly, setNightly] = useState(schedule?.enabled !== false);
  const [time, setTime] = useState(schedule?.time ?? DEFAULT_TIME);
  const [off, setOff] = useState<readonly SeoAuditCode[]>(
    settings.audit_config.disabled_checks ?? [],
  );
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    setProblem(null);
    try {
      const saved = await callOperation(client, seoSettingsUpdate, {
        expected_version: settings.version,
        audit_config: {
          ...settings.audit_config,
          schedule: { enabled: nightly, time },
          disabled_checks: [...off],
        },
      });
      queryClient.setQueryData(seoSettingsQuery(client, environmentId).queryKey, saved);
      toast.show({ message: t(m.settings.saved) });
      onClose();
    } catch (error) {
      const code = error instanceof ApiRequestError ? error.body?.errors[0]?.code : undefined;
      setProblem(
        t(code === 'CONFLICT' ? contentMessages.seo.conflict : contentMessages.seo.failed),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.settings.title)}
      footer={
        <Button variant="primary" disabled={saving} onClick={() => void save()}>
          {t(m.settings.save)}
        </Button>
      }
    >
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto">
        <div className="flex items-center justify-between gap-4">
          <label htmlFor="audit-nightly" className="text-sm font-medium">
            {t(m.settings.nightly)}
          </label>
          <Switch id="audit-nightly" checked={nightly} onCheckedChange={setNightly} />
        </div>
        {nightly ? (
          <Field
            id="audit-time"
            label={t(m.settings.time)}
            hint={t(m.settings.timeHint, { timeZone })}
          >
            <Select
              id="audit-time"
              value={time}
              onValueChange={setTime}
              // A time set through the API that is not on the hour stays.
              options={(HOURS.includes(time) ? HOURS : [time, ...HOURS]).map((value) => ({
                value,
                label: value,
              }))}
            />
          </Field>
        ) : null}
        <fieldset className="flex flex-col gap-2">
          <legend className="mb-2 text-sm font-medium">{t(m.settings.checks)}</legend>
          {SEO_AUDIT_CODES.map((code) => (
            <label key={code} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={!off.includes(code)}
                onCheckedChange={(checked) => {
                  setOff((held) =>
                    checked ? held.filter((other) => other !== code) : [...held, code],
                  );
                }}
              />
              {t(m.codes[code])}
            </label>
          ))}
        </fieldset>
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
