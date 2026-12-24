import {
  RECOMMENDATION_SOURCE_VALUES,
  type RecommendationSource,
  type RelationTypeValue,
} from '@commerce/contracts';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { merchandisingMessages } from '../lib/messages';
import { AVAILABLE_SOURCES, type StepDraft, type StrategyDraft } from '../lib/placement-form';
import { placementMessages } from '../lib/placement-messages';

const m = placementMessages.editor.strategy;
const sourceLabel = placementMessages.source;
const typeLabel = merchandisingMessages.relations.typeLabel;

/**
 * §12.6 strategy chain: ordered step cards (source, weight, max, fallback only, relation types;
 * move up / down instead of drag), the mode and the overfetch. Controlled: the placement editor
 * and each experiment variant own their value.
 */
export function StrategyEditor({
  value,
  onChange,
  relationTypes,
  readOnly,
  idPrefix,
}: {
  value: StrategyDraft;
  onChange: (next: StrategyDraft) => void;
  /** The placement's relation types; a step may narrow them. */
  relationTypes: readonly RelationTypeValue[];
  readOnly: boolean;
  idPrefix: string;
}) {
  const t = useT();
  const setStep = (index: number, patch: Partial<StepDraft>) => {
    onChange({
      ...value,
      steps: value.steps.map((step, at) => (at === index ? { ...step, ...patch } : step)),
    });
  };
  const move = (index: number, by: -1 | 1) => {
    const steps = [...value.steps];
    const [step] = steps.splice(index, 1);
    if (step === undefined) return;
    steps.splice(index + by, 0, step);
    onChange({ ...value, steps });
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-6">
        <div className="flex flex-col gap-1 text-sm">
          <span className="font-medium" id={`${idPrefix}-mode`}>
            {t(m.mode)}
          </span>
          <RadioGroup
            aria-labelledby={`${idPrefix}-mode`}
            className="flex gap-4"
            value={value.mode}
            disabled={readOnly}
            onValueChange={(mode) => {
              onChange({ ...value, mode: mode as StrategyDraft['mode'] });
            }}
          >
            <label className="flex items-center gap-2">
              <RadioGroupItem value="weighted_blend" />
              {t(m.blend)}
            </label>
            <label className="flex items-center gap-2">
              <RadioGroupItem value="chain_fill" />
              {t(m.fill)}
            </label>
          </RadioGroup>
        </div>
        <label className="flex w-28 flex-col gap-1 text-sm">
          <span className="font-medium">{t(m.overfetch)}</span>
          <Input
            className="num"
            inputMode="numeric"
            disabled={readOnly}
            value={value.overfetch}
            onChange={(event) => {
              onChange({ ...value, overfetch: event.target.value });
            }}
          />
        </label>
        <p className="text-muted-fg max-w-xs text-xs">{t(m.overfetchHint)}</p>
      </div>
      {value.steps.length === 0 ? <p className="text-muted-fg text-sm">{t(m.empty)}</p> : null}
      <ol className="flex flex-col gap-2">
        {value.steps.map((step, index) => {
          const n = index + 1;
          const heading = t(m.step, { n });
          return (
            <li
              // Steps have no id; the position names them (a reorder re-renders the cards).
              // eslint-disable-next-line react/no-array-index-key -- FE-20: a step has no identity of its own
              key={index}
              aria-label={heading}
              className="border-border flex flex-col gap-2 rounded-md border p-3"
            >
              <div className="flex flex-wrap items-end gap-3">
                <span className="text-muted-fg w-14 text-xs">{heading}</span>
                <label className="flex w-64 flex-col gap-1 text-xs">
                  {t(m.source)}
                  <Select
                    value={step.source}
                    disabled={readOnly}
                    onValueChange={(source) => {
                      setStep(index, { source: source as RecommendationSource });
                    }}
                    options={RECOMMENDATION_SOURCE_VALUES.map((source) => ({
                      value: source,
                      label: t(sourceLabel[source]),
                    }))}
                  />
                </label>
                <label className="flex w-24 flex-col gap-1 text-xs">
                  {t(m.weight)}
                  <Input
                    className="num"
                    inputMode="decimal"
                    disabled={readOnly}
                    value={step.weight}
                    onChange={(event) => {
                      setStep(index, { weight: event.target.value });
                    }}
                  />
                </label>
                <label className="flex w-20 flex-col gap-1 text-xs">
                  {t(m.max)}
                  <Input
                    className="num"
                    inputMode="numeric"
                    disabled={readOnly}
                    value={step.max}
                    onChange={(event) => {
                      setStep(index, { max: event.target.value });
                    }}
                  />
                </label>
                <label className="flex items-center gap-2 pb-2 text-xs">
                  <Switch
                    checked={step.fallback_only}
                    disabled={readOnly}
                    onCheckedChange={(checked) => {
                      setStep(index, { fallback_only: checked });
                    }}
                  />
                  {t(m.fallback)}
                </label>
                {readOnly ? null : (
                  <div className="ml-auto flex gap-1">
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t(m.up, { n })}
                      disabled={index === 0}
                      onClick={() => {
                        move(index, -1);
                      }}
                    >
                      <ArrowUp className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t(m.down, { n })}
                      disabled={index === value.steps.length - 1}
                      onClick={() => {
                        move(index, 1);
                      }}
                    >
                      <ArrowDown className="size-4" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t(m.remove, { n })}
                      onClick={() => {
                        onChange({ ...value, steps: value.steps.filter((_, at) => at !== index) });
                      }}
                    >
                      <X className="size-4" />
                    </Button>
                  </div>
                )}
              </div>
              {AVAILABLE_SOURCES.includes(step.source) ? null : (
                <p className="text-warn-fg text-xs">{t(m.notAvailable)}</p>
              )}
              {relationTypes.length > 1 ? (
                <fieldset className="flex flex-wrap items-center gap-3 text-xs">
                  <legend className="text-muted-fg mb-1">{t(m.stepTypes)}</legend>
                  {relationTypes.map((type) => (
                    <label key={type} className="flex items-center gap-1">
                      <Checkbox
                        checked={step.relation_types.includes(type)}
                        disabled={readOnly}
                        onCheckedChange={(checked) => {
                          setStep(index, {
                            relation_types: checked
                              ? [...step.relation_types, type]
                              : step.relation_types.filter((entry) => entry !== type),
                          });
                        }}
                      />
                      {t(typeLabel[type])}
                    </label>
                  ))}
                </fieldset>
              ) : null}
            </li>
          );
        })}
      </ol>
      {value.boosts.length > 0 ? (
        <p className="text-muted-fg text-xs">{t(m.boostsKept, { count: value.boosts.length })}</p>
      ) : null}
      {readOnly || value.steps.length >= 10 ? null : (
        <div>
          <Button
            onClick={() => {
              onChange({
                ...value,
                steps: [
                  ...value.steps,
                  {
                    source: 'copurchase',
                    weight: '',
                    max: '',
                    fallback_only: false,
                    relation_types: [],
                  },
                ],
              });
            }}
          >
            {t(m.add)}
          </Button>
        </div>
      )}
    </div>
  );
}
