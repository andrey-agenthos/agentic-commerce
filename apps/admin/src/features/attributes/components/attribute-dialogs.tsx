import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeChangeSlug,
  attributeChangeUnit,
  attributeConvertInputType,
  attributeDelete,
  type Attribute,
  type ImpactReport,
} from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  useToast,
} from '../../../shared/ui';
import { slugOf } from '../lib/attribute-form';
import { UNITS, type InputType } from '../lib/input-types';
import { INPUT_TYPE_GROUPS } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';
import { ImpactBody, ImpactSummary, errorText, useImpact } from './impact';

type DialogProps = {
  client: ApiClientOptions;
  attribute: Attribute;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** After a change went through (or was queued): refresh the page. */
  onChanged: (outcome: { async: boolean }) => void;
};

/** Applies a change; reports a queued job or closes. Returns the error text to show. */
function useApply(props: DialogProps) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async (run: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      const result = await run();
      const queued =
        (result as { report?: ImpactReport } | undefined)?.report?.execution === 'async';
      if (queued) toast.show({ message: t(m.impact.jobStarted) });
      props.onOpenChange(false);
      props.onChanged({ async: queued });
    } catch (caught) {
      setError(errorText(caught, t(m.impact.applyFailed)));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, apply };
}

function Problem({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-bad-fg text-sm">
      {error}
    </p>
  ) : null;
}

/** §12.8.1: the delete button waits for the preview and the typed slug (AC-F06-54). */
export function DeleteAttributeDialog(props: DialogProps) {
  const t = useT();
  const { client, attribute, open, onOpenChange } = props;
  const [typed, setTyped] = useState('');
  const { busy, error, apply } = useApply(props);
  const preview = useImpact(open, ['delete', attribute.id], () =>
    callOperation(client, attributeDelete, { id: attribute.id, dry_run: true }),
  );
  const report = preview.data?.report;
  const ready = preview.isSuccess && report?.blocked !== true;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.deleteAttributeTitle, { name: attribute.name })}
      description={t(m.impact.deleteAttributeBody)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button
            variant="danger"
            disabled={!ready || busy || typed !== attribute.slug}
            onClick={() => {
              void apply(() =>
                callOperation(client, attributeDelete, { id: attribute.id, confirm: true }),
              );
            }}
          >
            {t(report?.execution === 'async' ? m.impact.startJob : m.impact.deleteAttribute)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ImpactBody loading={preview.isPending} error={preview.error}>
          <ImpactSummary report={report} />
        </ImpactBody>
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.impact.typeSlug, { slug: attribute.slug })}</span>
          <Input
            aria-label={t(m.impact.typeSlugLabel)}
            autoComplete="off"
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
          />
        </label>
        <Problem error={error} />
      </div>
    </Dialog>
  );
}

/** §12.8.5: a new slug for an attribute in use; the old one keeps working. */
export function ChangeSlugDialog(props: DialogProps) {
  const t = useT();
  const { client, attribute, open, onOpenChange } = props;
  const [slug, setSlug] = useState(attribute.slug);
  const { busy, error, apply } = useApply(props);
  const next = slugOf(slug);
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.slugTitle, { name: attribute.name })}
      description={t(m.impact.slugBody)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={busy || next === '' || next === attribute.slug}
            onClick={() => {
              void apply(() =>
                callOperation(client, attributeChangeSlug, {
                  id: attribute.id,
                  slug: next,
                  confirm: true,
                }),
              );
            }}
          >
            {t(m.impact.slugConfirm)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        <label className="flex flex-col gap-1 text-sm">
          <span>{t(m.impact.slugNew)}</span>
          <Input
            value={slug}
            onChange={(event) => {
              setSlug(event.target.value);
            }}
          />
        </label>
        <Problem error={error} />
      </div>
    </Dialog>
  );
}

const unitOptions = (system: string) =>
  (UNITS[system] ?? []).map((code) => ({ value: code, label: code }));

/** §12.8.6: convert the numbers or only relabel them; the preview comes from the dry run. */
export function ChangeUnitDialog(props: DialogProps) {
  const t = useT();
  const { client, attribute, open, onOpenChange } = props;
  const [mode, setMode] = useState<'convert' | 'relabel'>('convert');
  const [unit, setUnit] = useState(attribute.unit ?? '');
  const { busy, error, apply } = useApply(props);
  const body = { id: attribute.id, unit, mode } as const;
  const preview = useImpact(open && unit !== '', ['unit', attribute.id, mode, unit], () =>
    callOperation(client, attributeChangeUnit, { ...body, dry_run: true }),
  );
  const report = preview.data?.report;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.unitTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={!preview.isSuccess || report?.blocked === true || busy}
            onClick={() => {
              void apply(() =>
                callOperation(client, attributeChangeUnit, { ...body, confirm: true }),
              );
            }}
          >
            {t(report?.execution === 'async' ? m.impact.startJob : m.impact.unitApply)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <RadioGroup
          value={mode}
          onValueChange={(value) => {
            setMode(value === 'relabel' ? 'relabel' : 'convert');
          }}
        >
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="convert" />
            {t(m.impact.unitConvert)}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <RadioGroupItem value="relabel" />
            {t(m.impact.unitRelabel)}
          </label>
        </RadioGroup>
        <div className="flex flex-col gap-1 text-sm">
          <span id="new-unit-label">{t(m.impact.unitNew)}</span>
          <Select
            aria-label={t(m.impact.unitNew)}
            value={unit}
            onValueChange={setUnit}
            options={unitOptions(attribute.unit_system)}
          />
        </div>
        <ImpactBody loading={unit !== '' ? preview.isPending : false} error={preview.error}>
          <ImpactSummary report={report} />
        </ImpactBody>
        <Problem error={error} />
      </div>
    </Dialog>
  );
}

/** §12.8.7: pick a target type; the dry run says what changes, lossy ones need a tick. */
export function ConvertDialog(props: DialogProps) {
  const t = useT();
  const { client, attribute, open, onOpenChange } = props;
  const [target, setTarget] = useState('');
  const [lossy, setLossy] = useState(false);
  const { busy, error, apply } = useApply(props);
  const options = INPUT_TYPE_GROUPS.flatMap((group) => group.types)
    .filter((type) => type !== attribute.input_type)
    .map((type: InputType) => ({ value: type, label: t(m.types[type]) }));
  const typed = options.find((option) => option.value === target)?.value;
  const preview = useImpact(
    open && typed !== undefined,
    ['convert', attribute.id, target, lossy],
    () =>
      callOperation(client, attributeConvertInputType, {
        id: attribute.id,
        to_input_type: target as InputType,
        confirm_lossy: lossy,
        dry_run: true,
      }),
  );
  const report = preview.data?.report;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.convertTitle)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.impact.cancel)}
          </Button>
          <Button
            variant="primary"
            disabled={!preview.isSuccess || report?.blocked === true || busy}
            onClick={() => {
              void apply(() =>
                callOperation(client, attributeConvertInputType, {
                  id: attribute.id,
                  to_input_type: target as InputType,
                  confirm_lossy: lossy,
                  confirm: true,
                }),
              );
            }}
          >
            {t(report?.execution === 'async' ? m.impact.startJob : m.impact.convertApply)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.impact.convertTarget)}</span>
          <Select
            aria-label={t(m.impact.convertTarget)}
            value={target}
            onValueChange={setTarget}
            options={options}
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox checked={lossy} onCheckedChange={setLossy} />
          {t(m.impact.convertLossy)}
        </label>
        {typed === undefined ? null : (
          <ImpactBody loading={preview.isPending} error={preview.error}>
            <ImpactSummary report={report} />
          </ImpactBody>
        )}
        <Problem error={error} />
      </div>
    </Dialog>
  );
}
