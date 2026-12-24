import {
  MAX_KEY_SPECS,
  MAX_PRODUCT_ATTRIBUTES,
  MAX_SELECTION_ATTRIBUTES,
  MAX_VARIANT_ATTRIBUTES,
  SELECTION_DISPLAY_VALUES,
  type Attribute,
  type ProductType,
} from '@commerce/contracts';
import { ArrowDown, ArrowUp, Ellipsis } from 'lucide-react';
import type { ReactNode } from 'react';
import { INPUT_TYPE_ICONS, attributesMessages } from '../../attributes';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Popover, Select, StatusBadge, Switch, Tooltip } from '../../../shared/ui';
import { productTypesMessages as m } from '../lib/messages';

export type Level = 'product' | 'variant';
export type Assignment =
  ProductType['product_attributes'][number] | ProductType['variant_attributes'][number];
type VariantAssignment = ProductType['variant_attributes'][number];

/** Input types that can be an option (BR-F06-21). */
export const OPTION_TYPES: readonly string[] = ['dropdown', 'swatch', 'boolean', 'numeric'];

export const isOption = (entry: Assignment): entry is VariantAssignment =>
  'is_variant_selection' in entry && entry.is_variant_selection;

/** The rows of a level in display order: options first at variant level (§12.6). */
export function orderedRows(type: ProductType, level: Level): Assignment[] {
  const rows: Assignment[] = [
    ...(level === 'product' ? type.product_attributes : type.variant_attributes),
  ].sort((a, b) => a.sort_order - b.sort_order);
  if (level === 'product') return rows;
  return [...rows.filter(isOption), ...rows.filter((entry) => !isOption(entry))];
}

export type AssignmentHandlers = {
  /** `product_type.update_attribute_assignment` with these fields. */
  onUpdate: (entry: Assignment, fields: Record<string, unknown>) => void;
  onToggleOption: (entry: VariantAssignment, next: boolean) => void;
  /** The level's attribute ids in the new order (`product_type.reorder_attributes`). */
  onReorder: (level: Level, ids: string[]) => void;
  onMove: ((entry: Assignment, to: Level) => void) | undefined;
  onRemove: (entry: Assignment) => void;
  onAssign: (level: Level) => void;
  onCreate: ((level: Level) => void) | undefined;
  /** The attribute's own form, in a dialog over this page (F25 §12.8.2). */
  onOpenAttribute: (entry: Assignment) => void;
};

type CardProps = AssignmentHandlers & {
  type: ProductType;
  level: Level;
  /** Full attribute definitions by slug (default group, required flag, value count, unit). */
  definitions: ReadonlyMap<string, Attribute>;
  groups: readonly { id: string; name: string }[];
  canWrite: boolean;
  busy: boolean;
};

function ValuesSummary({ definition }: { definition: Attribute | undefined }) {
  const t = useT();
  if (!definition) return null;
  const type = definition.input_type;
  if (type === 'dropdown' || type === 'multiselect' || type === 'swatch') {
    return (
      <span className="num">{t(m.assignments.valuesCount, { count: definition.value_count })}</span>
    );
  }
  if (type === 'numeric') {
    return (
      <span>
        {t(m.assignments.numeric, { unit: definition.unit_label ?? definition.unit ?? '' })}
      </span>
    );
  }
  return <span>{t(attributesMessages.types[type])}</span>;
}

/** B1A.4: a key specification of the type, at most six across both levels. */
function KeySpecSwitch({
  entry,
  type,
  disabled,
  onToggle,
}: {
  entry: Assignment;
  type: ProductType;
  disabled: boolean;
  onToggle: (next: boolean) => void;
}) {
  const t = useT();
  const used = [...type.product_attributes, ...type.variant_attributes].filter(
    (row) => row.is_key_spec,
  ).length;
  const full = !entry.is_key_spec && used >= MAX_KEY_SPECS;
  const control = (
    <Switch
      checked={entry.is_key_spec}
      disabled={disabled || full}
      aria-label={`${t(m.assignments.keySpec)}: ${entry.attribute.name}`}
      onCheckedChange={onToggle}
    />
  );
  return full ? (
    <Tooltip content={t(m.assignments.keySpecLimit, { max: MAX_KEY_SPECS })}>
      <span className="inline-flex">{control}</span>
    </Tooltip>
  ) : (
    control
  );
}

function OptionSwitch({
  entry,
  type,
  disabled,
  onToggle,
}: {
  entry: VariantAssignment;
  type: ProductType;
  disabled: boolean;
  onToggle: (next: boolean) => void;
}) {
  const t = useT();
  const on = entry.is_variant_selection;
  const reason = !OPTION_TYPES.includes(entry.attribute.input_type)
    ? m.assignments.optionNotEligible
    : !type.has_variants
      ? m.assignments.optionSingle
      : !on && type.variant_selection_count >= MAX_SELECTION_ATTRIBUTES
        ? m.assignments.optionLimit
        : null;
  const control = (
    <Switch
      checked={on}
      disabled={disabled || reason !== null}
      aria-label={`${t(m.assignments.variantOption)}: ${entry.attribute.name}`}
      onCheckedChange={onToggle}
    />
  );
  return reason ? (
    <Tooltip content={t(reason)}>
      <span className="inline-flex">{control}</span>
    </Tooltip>
  ) : (
    control
  );
}

function Row({
  entry,
  props,
  section,
  index,
}: {
  entry: Assignment;
  props: CardProps;
  /** The rows this one moves among (options move among options). */
  section: Assignment[];
  index: number;
}) {
  const t = useT();
  const { type, level, definitions, groups, canWrite, busy } = props;
  const definition = definitions.get(entry.attribute.slug);
  const Icon = INPUT_TYPE_ICONS[entry.attribute.input_type as Attribute['input_type']];
  const name = entry.attribute.name;
  const option = isOption(entry);
  const defaultGroup = definition?.group ?? null;
  const groupOverridden = definition
    ? (entry.group?.id ?? null) !== (defaultGroup?.id ?? null)
    : false;
  const disabled = !canWrite || busy;
  const allRows = orderedRows(type, level);
  const reorder = (offset: number) => {
    const target = section[index + offset];
    if (!target) return;
    const ids = allRows.map((row) => row.attribute.id);
    const from = ids.indexOf(entry.attribute.id);
    const to = ids.indexOf(target.attribute.id);
    ids[from] = target.attribute.id;
    ids[to] = entry.attribute.id;
    props.onReorder(level, ids);
  };
  const cell = (child: ReactNode) => <td className="px-2 py-2 align-middle">{child}</td>;
  return (
    <tr className="border-border border-t" data-testid={`assignment-${entry.attribute.slug}`}>
      {cell(
        <div className="flex items-center gap-2">
          <Icon aria-hidden="true" className="text-muted-fg size-4 shrink-0" />
          <div className="flex min-w-0 flex-col">
            <Button
              variant="ghost"
              size="sm"
              className="-ml-2.5 h-6 self-start"
              aria-label={t(m.assignments.open, { name })}
              onClick={() => {
                props.onOpenAttribute(entry);
              }}
            >
              {name}
            </Button>
            <span className="text-muted-fg font-mono text-xs">{entry.attribute.slug}</span>
          </div>
        </div>,
      )}
      {cell(
        <Select
          aria-label={`${t(m.assignments.group)}: ${name}`}
          disabled={disabled}
          value={groupOverridden ? (entry.group?.id ?? '') : ''}
          onValueChange={(next) => {
            props.onUpdate(entry, { group_id: next === '' ? null : next });
          }}
          options={[
            {
              value: '',
              label: t(m.assignments.inheritGroup, {
                name: defaultGroup?.name ?? t(m.assignments.noGroup),
              }),
            },
            ...groups.map((group) => ({ value: group.id, label: group.name })),
          ]}
        />,
      )}
      {cell(
        option ? (
          <span className="text-muted-fg text-sm">{t(m.assignments.always)}</span>
        ) : (
          <Select
            aria-label={`${t(m.assignments.required)}: ${name}`}
            disabled={disabled}
            value={
              entry.value_required_override === null
                ? ''
                : entry.value_required_override
                  ? 'yes'
                  : 'no'
            }
            onValueChange={(next) => {
              props.onUpdate(entry, {
                value_required_override: next === '' ? null : next === 'yes',
              });
            }}
            options={[
              {
                value: '',
                label: t(m.assignments.inheritRequired, {
                  value: t(definition?.value_required ? m.assignments.yes : m.assignments.no),
                }),
              },
              { value: 'yes', label: t(m.assignments.requiredYes) },
              { value: 'no', label: t(m.assignments.requiredNo) },
            ]}
          />
        ),
      )}
      {cell(
        <KeySpecSwitch
          entry={entry}
          type={type}
          disabled={disabled}
          onToggle={(next) => {
            props.onUpdate(entry, { is_key_spec: next });
          }}
        />,
      )}
      {cell(<ValuesSummary definition={definition} />)}
      {level === 'variant' && 'is_variant_selection' in entry ? (
        <>
          {cell(
            <OptionSwitch
              entry={entry}
              type={type}
              disabled={disabled}
              onToggle={(next) => {
                props.onToggleOption(entry, next);
              }}
            />,
          )}
          {cell(
            entry.is_variant_selection ? (
              <Select
                aria-label={`${t(m.assignments.displayColumn)}: ${name}`}
                disabled={disabled}
                value={entry.selection_display}
                onValueChange={(next) => {
                  props.onUpdate(entry, { selection_display: next });
                }}
                options={SELECTION_DISPLAY_VALUES.map((value) => ({
                  value,
                  label: t(m.assignments.display[value]),
                }))}
              />
            ) : null,
          )}
        </>
      ) : null}
      {cell(
        canWrite ? (
          <div className="flex items-center justify-end gap-1">
            <Button
              size="icon"
              variant="ghost"
              disabled={busy || index === 0}
              aria-label={t(m.assignments.moveUp, { name })}
              onClick={() => {
                reorder(-1);
              }}
            >
              <ArrowUp aria-hidden="true" className="size-4" />
            </Button>
            <Button
              size="icon"
              variant="ghost"
              disabled={busy || index === section.length - 1}
              aria-label={t(m.assignments.moveDown, { name })}
              onClick={() => {
                reorder(1);
              }}
            >
              <ArrowDown aria-hidden="true" className="size-4" />
            </Button>
            <Popover
              align="end"
              trigger={
                <Button size="icon" variant="ghost" aria-label={t(m.assignments.more, { name })}>
                  <Ellipsis aria-hidden="true" className="size-4" />
                </Button>
              }
            >
              <div className="flex flex-col gap-1">
                {props.onMove ? (
                  <Button
                    variant="ghost"
                    disabled={busy || option}
                    onClick={() => {
                      props.onMove?.(entry, level === 'product' ? 'variant' : 'product');
                    }}
                  >
                    {t(level === 'product' ? m.assignments.toVariant : m.assignments.toProduct)}
                  </Button>
                ) : null}
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    props.onRemove(entry);
                  }}
                >
                  {t(m.assignments.remove)}
                </Button>
              </div>
            </Popover>
          </div>
        ) : null,
      )}
    </tr>
  );
}

/** Card "Product attributes" or "Variant attributes" of the type editor (F06 §12.6). */
export function AssignmentsCard(props: CardProps) {
  const t = useT();
  const { type, level, canWrite, busy } = props;
  const rows = orderedRows(type, level);
  const options = rows.filter(isOption);
  const others = rows.filter((entry) => !isOption(entry));
  const max = level === 'product' ? MAX_PRODUCT_ATTRIBUTES : MAX_VARIANT_ATTRIBUTES;
  const columns = [
    m.assignments.attribute,
    m.assignments.group,
    m.assignments.required,
    m.assignments.keySpec,
    m.assignments.values,
    ...(level === 'variant' ? [m.assignments.option, m.assignments.displayColumn] : []),
    m.assignments.actions,
  ];
  const header = (
    <div className="flex items-center gap-2">
      <StatusBadge tone="neutral">
        {t(m.assignments.count, { count: rows.length, max })}
      </StatusBadge>
      {level === 'variant' && type.has_variants ? (
        <StatusBadge tone="neutral">
          {t(m.assignments.options, {
            count: type.variant_selection_count,
            max: MAX_SELECTION_ATTRIBUTES,
          })}
        </StatusBadge>
      ) : null}
      {canWrite ? (
        <>
          {props.onCreate ? (
            <Button
              disabled={busy}
              onClick={() => {
                props.onCreate?.(level);
              }}
            >
              {t(m.assignments.createAttribute)}
            </Button>
          ) : null}
          <Button
            variant="primary"
            disabled={busy || rows.length >= max}
            onClick={() => {
              props.onAssign(level);
            }}
          >
            {t(m.assignments.assign)}
          </Button>
        </>
      ) : null}
    </div>
  );
  const sectionRows = (section: Assignment[]) =>
    section.map((entry, index) => (
      <Row key={entry.attribute.id} entry={entry} props={props} section={section} index={index} />
    ));
  return (
    <Card title={t(level === 'product' ? m.cards.product : m.cards.variant)} actions={header}>
      {level === 'variant' && !type.has_variants ? (
        <p className="text-muted-fg text-sm">{t(m.cards.singleVariantNote)}</p>
      ) : null}
      {rows.length === 0 ? (
        <p className="text-muted-fg text-sm">
          {t(level === 'product' ? m.assignments.emptyProduct : m.assignments.emptyVariant)}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-muted-fg text-xs">
                {columns.map((column) => (
                  <th key={column.key} scope="col" className="px-2 py-1 font-medium">
                    {t(column)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {level === 'variant' && options.length > 0 ? (
                <>
                  {sectionRows(options)}
                  {others.length > 0 ? (
                    <tr>
                      <td
                        colSpan={columns.length}
                        className="text-muted-fg px-2 pt-3 pb-1 text-xs font-medium"
                      >
                        {t(m.assignments.otherVariant)}
                      </td>
                    </tr>
                  ) : null}
                  {sectionRows(others)}
                </>
              ) : (
                sectionRows(rows)
              )}
            </tbody>
          </table>
          {options.length > 1 ? (
            <p className="text-muted-fg mt-2 text-xs">{t(m.assignments.optionHint)}</p>
          ) : null}
        </div>
      )}
    </Card>
  );
}
