import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  attributeValueDelete,
  attributeValueMerge,
  type AttributeValue,
  type ImpactReport,
} from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Select, Sheet, useToast } from '../../../shared/ui';
import { attributesMessages as m } from '../lib/messages';
import { ImpactBody, ImpactSummary, errorText, useImpact } from './impact';

type Common = {
  client: ApiClientOptions;
  /** The attribute id. */
  attribute: string;
  /** All values loaded in the table, for the target and replacement pickers. */
  values: readonly AttributeValue[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void;
};

function useApply(props: Pick<Common, 'onOpenChange' | 'onChanged'>) {
  const t = useT();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const apply = async (run: () => Promise<unknown>, report: () => ImpactReport | undefined) => {
    setBusy(true);
    setError(null);
    try {
      const result = (await run()) as { impact?: ImpactReport } | undefined;
      const queued = (result?.impact ?? report())?.execution === 'async';
      if (queued) toast.show({ message: t(m.impact.jobStarted) });
      props.onOpenChange(false);
      props.onChanged();
    } catch (caught) {
      setError(errorText(caught, t(m.impact.applyFailed)));
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, apply };
}

/** §12.8.3: sources to a target, with the collision check of the dry run. */
export function MergeDialog({
  sources,
  ...props
}: Common & { sources: readonly AttributeValue[] }) {
  const t = useT();
  const { client, attribute, values, open, onOpenChange } = props;
  const sourceIds = new Set(sources.map((value) => value.id));
  const candidates = values.filter((value) => !sourceIds.has(value.id));
  const suggested = [...candidates].sort((a, b) => b.usage_count - a.usage_count)[0]?.id ?? '';
  const [chosen, setChosen] = useState('');
  const target = chosen === '' ? suggested : chosen;
  const { busy, error, apply } = useApply(props);
  const input = { attribute, target, sources: sources.map((value) => value.id) };
  const preview = useImpact(
    open && target !== '',
    ['merge', attribute, target, ...input.sources],
    () => callOperation(client, attributeValueMerge, { ...input, dry_run: true }),
  );
  const report = preview.data?.impact;
  const affected = preview.data?.affected;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.mergeTitle)}
      description={t(m.impact.mergeSources, {
        names: sources.map((value) => value.name).join(', '),
      })}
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
              void apply(
                () => callOperation(client, attributeValueMerge, { ...input, confirm: true }),
                () => report,
              );
            }}
          >
            {t(report?.execution === 'async' ? m.impact.startJob : m.impact.merge, {
              count: sources.length,
            })}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1 text-sm">
          <span>{t(m.impact.mergeTarget)}</span>
          <Select
            aria-label={t(m.impact.mergeTarget)}
            value={target}
            onValueChange={setChosen}
            options={candidates.map((value) => ({ value: value.id, label: value.name }))}
          />
        </div>
        <ImpactBody loading={target !== '' ? preview.isPending : false} error={preview.error}>
          {affected ? (
            <p className="num text-sm">
              {t(m.impact.mergePreview, {
                products: affected.products,
                variants: affected.variants,
                pages: affected.pages,
              })}
            </p>
          ) : null}
          <ImpactSummary report={report} />
        </ImpactBody>
        {error ? (
          <p role="alert" className="text-bad-fg text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

/** §12.8.8: a value in use asks for confirmation; a selection value asks for a replacement. */
export function ValueDeleteDialog({ value, ...props }: Common & { value: AttributeValue }) {
  const t = useT();
  const { client, attribute, values, open, onOpenChange } = props;
  const [replacement, setReplacement] = useState('');
  const [remove, setRemove] = useState(false);
  const { busy, error, apply } = useApply(props);
  const input = {
    id: value.id,
    attribute,
    ...(replacement === '' ? {} : { replacement_value_id: replacement }),
  };
  const preview = useImpact(open, ['value-delete', value.id, replacement], () =>
    callOperation(client, attributeValueDelete, { ...input, dry_run: true }),
  );
  const report = preview.data?.impact;
  const selection =
    report?.blocking_reasons.some((reason) => reason.code === 'VALUE_IN_USE_AS_SELECTION') ?? false;
  const used = value.usage_count > 0;
  const needsReplacement = selection && replacement === '';
  const confirmed = !used || replacement !== '' || remove;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.impact.valueDeleteTitle, { name: value.name })}
      description={t(m.impact.valueDeleteBody, { count: value.usage_count })}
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
            disabled={!preview.isSuccess || needsReplacement || !confirmed || busy}
            onClick={() => {
              void apply(
                () => callOperation(client, attributeValueDelete, { ...input, confirm: true }),
                () => report,
              );
            }}
          >
            {t(m.impact.valueDelete)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ImpactBody loading={preview.isPending} error={preview.error}>
          {selection || replacement !== '' ? (
            <div className="flex flex-col gap-1 text-sm">
              <span>{t(m.impact.valueDeleteReplacement)}</span>
              <Select
                aria-label={t(m.impact.valueDeleteReplacement)}
                value={replacement}
                onValueChange={setReplacement}
                options={values
                  .filter((other) => other.id !== value.id)
                  .map((other) => ({ value: other.id, label: other.name }))}
              />
            </div>
          ) : used ? (
            <label className="flex items-center gap-2 text-sm">
              <Checkbox checked={remove} onCheckedChange={setRemove} />
              {t(m.impact.valueDeleteRemove)}
            </label>
          ) : null}
          <ImpactSummary report={selection ? undefined : report} />
        </ImpactBody>
        {error ? (
          <p role="alert" className="text-bad-fg text-sm">
            {error}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}

type ReviewProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  result:
    | {
        invalid_count: number;
        items: { owner: { type: string; id: string }; reason: string; code: string }[];
      }
    | undefined;
  loading: boolean;
};

/** The "Review" drawer of `attribute.validate_existing` (§12.3.1). */
export function ReviewSheet({ open, onOpenChange, result, loading }: ReviewProps) {
  const t = useT();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} title={t(m.detail.reviewTitle)} size="md">
      {loading ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.impact.calculating)}
        </p>
      ) : result === undefined || result.invalid_count === 0 ? (
        <p className="text-sm">{t(m.detail.reviewNone)}</p>
      ) : (
        <ul className="flex flex-col gap-2 text-sm">
          {result.items.map((item) => (
            <li key={`${item.owner.id}-${item.code}`} className="num">
              {t(m.detail.reviewRow, { owner: item.owner.id, reason: item.reason })}
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
