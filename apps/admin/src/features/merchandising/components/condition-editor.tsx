import {
  MAX_MATCH_CONDITIONS,
  MATCH_CONDITION_KINDS,
  type MatchConditionKind,
} from '@commerce/contracts';
import { Plus, Trash2 } from 'lucide-react';
import {
  Controller,
  useFieldArray,
  useWatch,
  type Control,
  type UseFormRegister,
} from 'react-hook-form';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { useCreateEntity } from '../../search-settings';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { AttributePicker, AttributeValuePicker, type RuleClient } from './attribute-pickers';
import {
  COMPARE_OPS,
  emptyCondition,
  emptyRow,
  isComplementType,
  type RuleDraft,
} from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';

const m = ruleMessages.builder;
type Search = (query: string, signal: AbortSignal) => Promise<PickerOption[]>;

/**
 * §12.4 step 4: the condition cards, one editor per §5.2.1 kind, at most 10 (the add menu turns
 * off at the cap). Weights show in weighted mode only.
 */
export function ConditionsEditor({
  control,
  register,
  readOnly,
  collectionSearch,
  client,
}: {
  control: Control<RuleDraft>;
  register: UseFormRegister<RuleDraft>;
  readOnly: boolean;
  collectionSearch: Search;
  client: RuleClient;
}) {
  const t = useT();
  const conditions = useFieldArray({ control, name: 'conditions' });
  const mode = useWatch({ control, name: 'match_mode' });
  const relationType = useWatch({ control, name: 'relation_type' });
  const full = conditions.fields.length >= MAX_MATCH_CONDITIONS;

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-end gap-4">
        <Field id="rule-match-mode" label={t(m.matchMode)}>
          <Controller
            control={control}
            name="match_mode"
            render={({ field }) => (
              <RadioGroup
                id="rule-match-mode"
                className="flex gap-4"
                value={field.value}
                disabled={readOnly}
                onValueChange={field.onChange}
              >
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="all_required" />
                  {t(m.allRequired)}
                </label>
                <label className="flex items-center gap-2 text-sm">
                  <RadioGroupItem value="weighted" />
                  {t(m.weighted)}
                </label>
              </RadioGroup>
            )}
          />
        </Field>
        {mode === 'weighted' ? (
          <div className="w-40">
            <Field id="rule-min-score" label={t(m.minScore)}>
              <Input
                id="rule-min-score"
                className="num"
                inputMode="decimal"
                disabled={readOnly}
                {...register('min_match_score')}
              />
            </Field>
          </div>
        ) : null}
      </div>
      <p className="text-muted-fg num text-xs">
        {t(m.conditionsCount, { count: conditions.fields.length, max: MAX_MATCH_CONDITIONS })}
      </p>
      {conditions.fields.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.noConditions)}</p>
      ) : null}
      <ol className="flex flex-col gap-3">
        {conditions.fields.map((field, index) => (
          <li key={field.id}>
            <ConditionCard
              control={control}
              register={register}
              index={index}
              kind={field.kind}
              weighted={mode === 'weighted'}
              complement={isComplementType(relationType)}
              readOnly={readOnly}
              collectionSearch={collectionSearch}
              client={client}
              onRemove={() => {
                conditions.remove(index);
              }}
            />
          </li>
        ))}
      </ol>
      {readOnly ? null : (
        <div className="flex items-center gap-3">
          <DropdownMenu>
            <DropdownMenuTrigger asChild disabled={full}>
              <Button disabled={full}>
                <Plus className="size-3.5" />
                {t(m.addCondition)}
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              {MATCH_CONDITION_KINDS.map((kind) => (
                <DropdownMenuItem
                  key={kind}
                  onSelect={() => {
                    conditions.append(emptyCondition(kind));
                  }}
                >
                  {t(m.kind[kind])}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          {full ? (
            <p role="status" className="text-muted-fg text-xs">
              {t(m.conditionLimit, { max: MAX_MATCH_CONDITIONS })}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}

function ConditionCard({
  control,
  register,
  index,
  kind,
  weighted,
  complement,
  readOnly,
  collectionSearch,
  client,
  onRemove,
}: {
  control: Control<RuleDraft>;
  register: UseFormRegister<RuleDraft>;
  index: number;
  kind: MatchConditionKind;
  weighted: boolean;
  complement: boolean;
  readOnly: boolean;
  collectionSearch: Search;
  client: RuleClient;
  onRemove: () => void;
}) {
  const t = useT();
  const id = (name: string) => `rule-condition-${String(index)}-${name}`;
  const numericSource = useWatch({ control, name: `conditions.${index}.numeric_source` });
  const disabled = useWatch({ control, name: `conditions.${index}.disabled` });
  const attribute = useWatch({ control, name: `conditions.${index}.attribute` });
  const title = t(m.conditionTitle, { index: index + 1, kind: t(m.kind[kind]) });
  const pair = (
    <div className="grid grid-cols-2 gap-3">
      <Field id={id('source')} label={t(m.sourceAttribute)}>
        <Controller
          control={control}
          name={`conditions.${index}.source_attribute`}
          render={({ field }) => (
            <AttributePicker
              client={client}
              id={id('source')}
              label={t(m.sourceAttribute)}
              value={field.value}
              disabled={readOnly}
              onChange={field.onChange}
            />
          )}
        />
      </Field>
      <Field id={id('target')} label={t(m.targetAttribute)}>
        <Controller
          control={control}
          name={`conditions.${index}.target_attribute`}
          render={({ field }) => (
            <AttributePicker
              client={client}
              id={id('target')}
              label={t(m.targetAttribute)}
              value={field.value}
              disabled={readOnly}
              onChange={field.onChange}
            />
          )}
        />
      </Field>
    </div>
  );

  return (
    <section aria-label={title} className="border-border flex flex-col gap-3 rounded-md border p-3">
      <div className="flex items-center gap-3">
        <h3 className="text-sm font-medium">{title}</h3>
        <label className="ml-auto flex items-center gap-2 text-xs">
          <Controller
            control={control}
            name={`conditions.${index}.required`}
            render={({ field }) => (
              <Switch
                aria-label={t(m.required)}
                checked={field.value}
                disabled={readOnly}
                onCheckedChange={field.onChange}
              />
            )}
          />
          {t(m.required)}
        </label>
        {readOnly ? null : (
          <Button
            variant="ghost"
            size="icon"
            aria-label={t(m.removeCondition, { index: index + 1 })}
            onClick={onRemove}
          >
            <Trash2 className="size-4" />
          </Button>
        )}
      </div>
      {kind === 'attribute_equal' || kind === 'attribute_contains' ? pair : null}
      {kind === 'attribute_compatible' || kind === 'size_compatible' ? (
        <>
          {pair}
          <ValueMapEditor
            control={control}
            client={client}
            index={index}
            label={t(kind === 'size_compatible' ? m.sizeTable : m.map)}
            readOnly={readOnly}
          />
        </>
      ) : null}
      {kind === 'numeric_compare' ? (
        <div className="grid grid-cols-3 gap-3">
          <Field id={id('numeric-source')} label={t(m.sourceValue)}>
            <Controller
              control={control}
              name={`conditions.${index}.numeric_source`}
              render={({ field }) => (
                <Select
                  id={id('numeric-source')}
                  value={field.value}
                  disabled={readOnly}
                  onValueChange={field.onChange}
                  options={[
                    { value: 'price', label: t(m.sourcePrice) },
                    { value: 'attribute', label: t(m.sourceAttr) },
                  ]}
                />
              )}
            />
          </Field>
          {numericSource === 'attribute' ? (
            <Field id={id('source')} label={t(m.sourceAttribute)}>
              <Controller
                control={control}
                name={`conditions.${index}.source_attribute`}
                render={({ field }) => (
                  <AttributePicker
                    client={client}
                    id={id('source')}
                    label={t(m.sourceAttribute)}
                    numeric
                    value={field.value}
                    disabled={readOnly}
                    onChange={field.onChange}
                  />
                )}
              />
            </Field>
          ) : (
            <div />
          )}
          <div />
          <Field id={id('target')} label={t(m.targetAttribute)}>
            <Controller
              control={control}
              name={`conditions.${index}.target_attribute`}
              render={({ field }) => (
                <AttributePicker
                  client={client}
                  id={id('target')}
                  label={t(m.targetAttribute)}
                  numeric
                  value={field.value}
                  disabled={readOnly}
                  onChange={field.onChange}
                />
              )}
            />
          </Field>
          <Field id={id('op')} label={t(m.operator)}>
            <Controller
              control={control}
              name={`conditions.${index}.op`}
              render={({ field }) => (
                <Select
                  id={id('op')}
                  value={field.value}
                  disabled={readOnly}
                  onValueChange={(value) => {
                    field.onChange(value);
                  }}
                  options={COMPARE_OPS.map((op) => ({ value: op, label: t(m.op[op]) }))}
                />
              )}
            />
          </Field>
        </div>
      ) : null}
      {kind === 'price_ratio' ? (
        <div className="flex flex-col gap-1">
          <div className="grid grid-cols-2 gap-3">
            <Field id={id('min')} label={t(m.ratioMin)}>
              <Input
                id={id('min')}
                className="num"
                inputMode="decimal"
                disabled={readOnly}
                {...register(`conditions.${index}.min`)}
              />
            </Field>
            <Field id={id('max')} label={t(m.ratioMax)}>
              <Input
                id={id('max')}
                className="num"
                inputMode="decimal"
                disabled={readOnly}
                {...register(`conditions.${index}.max`)}
              />
            </Field>
          </div>
          <p className="text-muted-fg text-xs">{t(m.ratioHint)}</p>
        </div>
      ) : null}
      {kind === 'same_collection' ? (
        <Controller
          control={control}
          name={`conditions.${index}.collections`}
          render={({ field }) => (
            <div className="flex flex-col gap-1">
              <CollectionsPicker
                label={t(m.collections)}
                disabled={readOnly}
                value={field.value}
                environmentId={client.environmentId}
                search={collectionSearch}
                onChange={field.onChange}
              />
              <p className="text-muted-fg text-xs">{t(m.collectionsHint)}</p>
            </div>
          )}
        />
      ) : null}
      {kind === 'same_attribute_group_value' ? (
        <Field id={id('attribute')} label={t(m.attribute)}>
          <Controller
            control={control}
            name={`conditions.${index}.attribute`}
            render={({ field }) => (
              <AttributePicker
                client={client}
                id={id('attribute')}
                label={t(m.attribute)}
                value={field.value}
                disabled={readOnly}
                onChange={field.onChange}
              />
            )}
          />
        </Field>
      ) : null}
      {kind === 'next_value' ? (
        <div className="grid grid-cols-2 gap-3">
          <Field id={id('attribute')} label={t(m.attribute)}>
            <Controller
              control={control}
              name={`conditions.${index}.attribute`}
              render={({ field }) => (
                <AttributePicker
                  client={client}
                  id={id('attribute')}
                  label={t(m.attribute)}
                  value={field.value}
                  disabled={readOnly}
                  onChange={field.onChange}
                />
              )}
            />
          </Field>
          <Field id={id('values')} label={t(m.nextValues)} hint={t(m.nextValuesHint)}>
            <Controller
              control={control}
              name={`conditions.${index}.values`}
              render={({ field }) => (
                <AttributeValuePicker
                  client={client}
                  attribute={attribute}
                  id={id('values')}
                  label={t(m.nextValues)}
                  multiple
                  value={field.value}
                  disabled={readOnly}
                  onChange={field.onChange}
                />
              )}
            />
          </Field>
        </div>
      ) : null}
      {kind === 'not_same_leaf_category' ? (
        <div className="flex flex-col gap-1">
          <label className="flex items-center gap-2 text-sm">
            <Controller
              control={control}
              name={`conditions.${index}.disabled`}
              render={({ field }) => (
                <Switch
                  aria-label={t(m.allowSameLeaf)}
                  checked={field.value}
                  disabled={readOnly}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            {t(m.allowSameLeaf)}
          </label>
          <p className="text-muted-fg text-xs">{t(m.allowSameLeafHint)}</p>
          {disabled && complement ? (
            <p role="alert" className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-xs">
              {t(m.warning.same_leaf_category_allowed)}
            </p>
          ) : null}
        </div>
      ) : null}
      {weighted ? (
        <div className="w-40">
          <Field id={id('weight')} label={t(m.weight)}>
            <Input
              id={id('weight')}
              className="num"
              inputMode="decimal"
              disabled={readOnly}
              {...register(`conditions.${index}.weight`)}
            />
          </Field>
        </div>
      ) : null}
      {weighted && index === 0 ? <p className="text-muted-fg text-xs">{t(m.weightHint)}</p> : null}
    </section>
  );
}

/** The compatibility map / size table: source value → target values (§12.4 step 4). */
function ValueMapEditor({
  control,
  client,
  index,
  label,
  readOnly,
}: {
  control: Control<RuleDraft>;
  client: RuleClient;
  index: number;
  label: string;
  readOnly: boolean;
}) {
  const t = useT();
  const source = useWatch({ control, name: `conditions.${index}.source_attribute` });
  const target = useWatch({ control, name: `conditions.${index}.target_attribute` });
  const rows = useFieldArray({ control, name: `conditions.${index}.rows` });
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <span className="text-sm font-medium">{label}</span>
      {rows.fields.length === 0 ? (
        <p className="text-muted-fg text-xs">{t(m.mapEmpty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left text-xs">
              <th className="w-48 py-1 font-normal">{t(m.mapSource)}</th>
              <th className="py-1 font-normal">{t(m.mapTargets)}</th>
              <th className="w-10" />
            </tr>
          </thead>
          <tbody>
            {rows.fields.map((row, rowIndex) => (
              <tr key={row.id}>
                <td className="py-1 pr-2">
                  <Controller
                    control={control}
                    name={`conditions.${index}.rows.${rowIndex}.source`}
                    render={({ field }) => (
                      <AttributeValuePicker
                        client={client}
                        attribute={source}
                        label={t(m.mapSourceRow, { index: rowIndex + 1 })}
                        value={field.value}
                        disabled={readOnly}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </td>
                <td className="py-1 pr-2">
                  <Controller
                    control={control}
                    name={`conditions.${index}.rows.${rowIndex}.targets`}
                    render={({ field }) => (
                      <AttributeValuePicker
                        client={client}
                        attribute={target}
                        label={t(m.mapTargetsRow, { index: rowIndex + 1 })}
                        multiple
                        value={field.value}
                        disabled={readOnly}
                        onChange={field.onChange}
                      />
                    )}
                  />
                </td>
                <td className="py-1">
                  {readOnly ? null : (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t(m.mapRemove, { index: rowIndex + 1 })}
                      onClick={() => {
                        rows.remove(rowIndex);
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {readOnly ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              rows.append(emptyRow());
            }}
          >
            {t(m.mapAdd)}
          </Button>
        </div>
      )}
    </div>
  );
}

/** The collections of a condition, with "Create collection" in a dialog (F25 §12.8.2). */
function CollectionsPicker({
  label,
  disabled,
  value,
  environmentId,
  search,
  onChange,
}: {
  label: string;
  disabled: boolean;
  value: PickerOption[];
  environmentId: string;
  search: Search;
  onChange: (value: PickerOption[]) => void;
}) {
  const { onCreate, dialog } = useCreateEntity(disabled ? '' : 'collection', (option) => {
    onChange([...value.filter((entry) => entry.id !== option.id), option]);
  });
  return (
    <>
      <EntityPicker
        label={label}
        multiple
        disabled={disabled}
        value={value}
        queryKey={['merch-rule-collections', environmentId]}
        search={search}
        {...(onCreate === undefined ? {} : { onCreate })}
        onChange={onChange}
      />
      {dialog}
    </>
  );
}
