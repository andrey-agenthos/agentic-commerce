import {
  PLACEMENT_EXPERIMENT_ASSIGNMENT_VALUES,
  PLACEMENT_EXPERIMENT_METRIC_VALUES,
  type Placement,
  type RelationTypeValue,
} from '@commerce/contracts';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Dialog,
  Input,
  Select,
  StatusBadge,
  Switch,
  type StatusTone,
} from '../../../shared/ui';
import {
  emptyExperiment,
  emptyVariant,
  experimentSum,
  type ExperimentDraft,
  type StrategyDraft,
  type VariantDraft,
} from '../lib/placement-form';
import { placementMessages } from '../lib/placement-messages';
import { StrategyEditor } from './strategy-editor';

const m = placementMessages.experiment;

export const EXPERIMENT_TONE: Record<NonNullable<Placement['experiment']>['status'], StatusTone> = {
  draft: 'neutral',
  running: 'info',
  stopped: 'warn',
};

type Actions = {
  start: () => void;
  stop: (winner: string | null) => void;
  promote: (winner: string) => void;
};

/**
 * §12.6 Experiment: variants (key, label, weight, max items, own strategy), assignment and
 * primary metric, and for a saved placement the lifecycle (start, stop with a winner, promote).
 * While it runs the variants are read-only (E21). Results wait for F11.9 tracking.
 */
export function ExperimentPanel({
  value,
  onChange,
  stored,
  baseStrategy,
  relationTypes,
  readOnly,
  dirty,
  actions,
}: {
  value: ExperimentDraft | null;
  onChange: (next: ExperimentDraft | null) => void;
  /** The saved experiment (state, dates, winner); null for a new or unsaved one. */
  stored: Placement['experiment'];
  baseStrategy: StrategyDraft;
  relationTypes: readonly RelationTypeValue[];
  readOnly: boolean;
  dirty: boolean;
  actions: Actions | null;
}) {
  const t = useT();
  const format = useFormat();
  const [dialog, setDialog] = useState<'start' | 'stop' | 'promote' | null>(null);
  const [winner, setWinner] = useState(stored?.winner ?? '');
  const running = stored?.status === 'running';
  const locked = readOnly || running;
  const close = () => {
    setDialog(null);
  };

  if (value === null) {
    return (
      <div className="flex items-center gap-3">
        <p className="text-muted-fg text-sm">{t(m.none)}</p>
        {readOnly ? null : (
          <Button
            onClick={() => {
              onChange(emptyExperiment());
            }}
          >
            {t(m.add)}
          </Button>
        )}
      </div>
    );
  }

  const setVariant = (index: number, patch: Partial<VariantDraft>) => {
    onChange({
      ...value,
      variants: value.variants.map((variant, at) =>
        at === index ? { ...variant, ...patch } : variant,
      ),
    });
  };
  const sum = experimentSum(value);
  const keys = value.variants.map((variant) => variant.key);
  const winnerOptions = keys.map((key) => ({ value: key, label: key }));

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3 text-sm">
        {stored === null ? null : (
          <StatusBadge tone={EXPERIMENT_TONE[stored.status]}>
            {t(m.status[stored.status])}
          </StatusBadge>
        )}
        {stored?.started_at ? (
          <span className="text-muted-fg text-xs">
            {t(m.startedAt, { date: format.date(stored.started_at) })}
          </span>
        ) : null}
        {stored?.winner ? (
          <span className="text-xs">{t(m.winner, { key: stored.winner })}</span>
        ) : null}
        {actions !== null && !readOnly ? (
          <div className="ml-auto flex gap-2">
            {stored?.status === 'draft' ? (
              <Button
                disabled={dirty}
                onClick={() => {
                  setDialog('start');
                }}
              >
                {t(m.start)}
              </Button>
            ) : null}
            {running ? (
              <Button
                onClick={() => {
                  setDialog('stop');
                }}
              >
                {t(m.stop)}
              </Button>
            ) : null}
            {stored !== null && stored.status !== 'draft' ? (
              <Button
                disabled={dirty}
                onClick={() => {
                  setDialog('promote');
                }}
              >
                {t(m.promote)}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {dirty && stored?.status === 'draft' ? (
        <p className="text-muted-fg text-xs">{t(m.saveFirst)}</p>
      ) : null}
      {running ? <p className="text-muted-fg text-xs">{t(m.lockedRunning)}</p> : null}
      <div className="flex flex-wrap gap-4">
        <label className="flex w-52 flex-col gap-1 text-xs">
          {t(m.assignment)}
          <Select
            value={value.assignment}
            disabled={locked}
            onValueChange={(assignment) => {
              onChange({ ...value, assignment: assignment as ExperimentDraft['assignment'] });
            }}
            options={PLACEMENT_EXPERIMENT_ASSIGNMENT_VALUES.map((entry) => ({
              value: entry,
              label: t(m.assignmentValue[entry]),
            }))}
          />
        </label>
        <label className="flex w-60 flex-col gap-1 text-xs">
          {t(m.metric)}
          <Select
            value={value.primary_metric}
            disabled={readOnly}
            onValueChange={(metric) => {
              onChange({ ...value, primary_metric: metric as ExperimentDraft['primary_metric'] });
            }}
            options={PLACEMENT_EXPERIMENT_METRIC_VALUES.map((entry) => ({
              value: entry,
              label: t(m.metricValue[entry]),
            }))}
          />
        </label>
      </div>
      <ul className="flex flex-col gap-2">
        {value.variants.map((variant, index) => {
          const heading = t(m.variant, { key: variant.key });
          return (
            <li
              // eslint-disable-next-line react/no-array-index-key -- FE-20: a variant's key is being edited, its position is stable
              key={index}
              aria-label={heading}
              className="border-border flex flex-col gap-2 rounded-md border p-3"
            >
              <div className="flex flex-wrap items-end gap-3">
                <label className="flex w-24 flex-col gap-1 text-xs">
                  {t(m.variantKey)}
                  <Input
                    className="num"
                    disabled={locked}
                    maxLength={32}
                    value={variant.key}
                    onChange={(event) => {
                      setVariant(index, { key: event.target.value });
                    }}
                  />
                </label>
                <label className="flex w-48 flex-col gap-1 text-xs">
                  {t(m.variantLabel)}
                  <Input
                    disabled={readOnly}
                    maxLength={80}
                    value={variant.label}
                    onChange={(event) => {
                      setVariant(index, { label: event.target.value });
                    }}
                  />
                </label>
                <label className="flex w-24 flex-col gap-1 text-xs">
                  {t(m.variantWeight)}
                  <Input
                    className="num"
                    inputMode="numeric"
                    disabled={locked}
                    value={variant.weight}
                    onChange={(event) => {
                      setVariant(index, { weight: event.target.value });
                    }}
                  />
                </label>
                <label className="flex w-24 flex-col gap-1 text-xs">
                  {t(m.variantMax)}
                  <Input
                    className="num"
                    inputMode="numeric"
                    disabled={locked}
                    value={variant.max_items}
                    onChange={(event) => {
                      setVariant(index, { max_items: event.target.value });
                    }}
                  />
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs">
                  <Switch
                    checked={variant.override}
                    disabled={locked}
                    onCheckedChange={(checked) => {
                      setVariant(index, {
                        override: checked,
                        ...(checked ? { strategy: structuredClone(baseStrategy) } : {}),
                      });
                    }}
                  />
                  {t(m.override)}
                </label>
                {locked || value.variants.length <= 2 ? null : (
                  <Button
                    className="ml-auto"
                    variant="ghost"
                    size="icon"
                    aria-label={t(m.removeVariant, { key: variant.key })}
                    onClick={() => {
                      onChange({
                        ...value,
                        variants: value.variants.filter((_, at) => at !== index),
                      });
                    }}
                  >
                    <X className="size-4" />
                  </Button>
                )}
              </div>
              {variant.override ? (
                <StrategyEditor
                  value={variant.strategy}
                  onChange={(strategy) => {
                    setVariant(index, { strategy });
                  }}
                  relationTypes={relationTypes}
                  readOnly={locked}
                  idPrefix={`variant-${String(index)}`}
                />
              ) : (
                <p className="text-muted-fg text-xs">{t(m.overrideHint)}</p>
              )}
            </li>
          );
        })}
      </ul>
      <div className="flex items-center gap-3">
        <span className={`num text-sm ${sum === 100 ? 'text-muted-fg' : 'text-bad-fg'}`}>
          {t(m.sum, { sum })}
        </span>
        {locked ? null : (
          <>
            {value.variants.length < 10 ? (
              <Button
                onClick={() => {
                  const key = String.fromCharCode(65 + value.variants.length);
                  onChange({ ...value, variants: [...value.variants, emptyVariant(key, 0)] });
                }}
              >
                {t(m.addVariant)}
              </Button>
            ) : null}
            <Button
              variant="ghost"
              onClick={() => {
                onChange(null);
              }}
            >
              {t(m.remove)}
            </Button>
          </>
        )}
      </div>
      <p className="text-muted-fg text-xs">{t(m.results)}</p>
      <ConfirmDialog
        open={dialog === 'start'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t(m.startTitle)}
        body={t(m.startBody)}
        confirmLabel={t(m.start)}
        onConfirm={() => {
          close();
          actions?.start();
        }}
      />
      <Dialog
        open={dialog === 'stop' || dialog === 'promote'}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        title={t(dialog === 'promote' ? m.promoteTitle : m.stopTitle)}
        description={t(dialog === 'promote' ? m.promoteBody : m.stopBody)}
        footer={
          <Button
            variant="primary"
            disabled={dialog === 'promote' && winner === ''}
            onClick={() => {
              const chosen = winner === '' ? null : winner;
              close();
              if (dialog === 'promote' && chosen !== null) actions?.promote(chosen);
              else actions?.stop(chosen);
            }}
          >
            {t(dialog === 'promote' ? m.promote : m.stop)}
          </Button>
        }
      >
        <label className="flex flex-col gap-1 text-sm">
          {t(m.pickWinner)}
          <Select
            value={winner}
            onValueChange={setWinner}
            options={
              dialog === 'promote'
                ? winnerOptions
                : [{ value: '', label: t(m.noWinner) }, ...winnerOptions]
            }
          />
        </label>
      </Dialog>
    </div>
  );
}
