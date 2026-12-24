import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  INPUT_TYPE_VALUES,
  MAX_SELECTION_ATTRIBUTES,
  MOVE_STRATEGY_VALUES,
  attributeCreate,
  productTypeAssignAttributes,
  productTypeDelete,
  productTypeDuplicate,
  productTypeMoveAttributeLevel,
  productTypeUnassignAttributes,
  productTypeUpdateAttributeAssignment,
  type Attribute,
  type ImpactReport,
  type ProductType,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useId, useState } from 'react';
import {
  AttributeEditor,
  ImpactBody,
  ImpactSummary,
  attributesMessages,
  emptyDraft,
  isEmptyDraft,
  toValueInput,
  useImpact,
  type AttributeDraft,
  type EditorContext,
} from '../../attributes';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
} from '../../../shared/ui';
import { assignableAttributesQuery } from '../api/queries';
import { productTypesMessages as m } from '../lib/messages';
import { OPTION_TYPES, type Assignment, type Level } from './assignments-card';

export type Run = <T>(
  call: () => Promise<T>,
  message?: MessageDescriptor,
  values?: Record<string, string | number>,
) => Promise<T | undefined>;

type BaseProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  type: ProductType;
  client: ApiClientOptions & { environmentId: string };
  run: Run;
  busy: boolean;
};

const close = (props: BaseProps) => () => {
  props.onOpenChange(false);
};

function CancelButton({ props }: { props: BaseProps }) {
  const t = useT();
  return <Button onClick={close(props)}>{t(m.assignDialog.cancel)}</Button>;
}

/** One default-value editor per new option (BR-F06-23). */
function DefaultEditors({
  attributes,
  drafts,
  onChange,
  context,
}: {
  attributes: readonly Attribute[];
  drafts: Readonly<Record<string, AttributeDraft>>;
  onChange: (id: string, draft: AttributeDraft) => void;
  context: EditorContext;
}) {
  return (
    <div className="flex flex-col gap-3">
      {attributes.map((attribute) => (
        <div key={attribute.id} className="flex flex-col gap-1">
          <label htmlFor={`default-${attribute.id}`} className="text-sm font-medium">
            {attribute.name}
          </label>
          <AttributeEditor
            attribute={attribute}
            draft={drafts[attribute.id] ?? emptyDraft(attribute)}
            onChange={(draft) => {
              onChange(attribute.id, draft);
            }}
            onBlur={() => undefined}
            id={`default-${attribute.id}`}
            label={attribute.name}
            invalid={false}
            context={{ ...context, canCreateValues: () => false }}
            isOption
          />
        </div>
      ))}
    </div>
  );
}

const defaultsOf = (
  attributes: readonly Attribute[],
  drafts: Readonly<Record<string, AttributeDraft>>,
) =>
  Object.fromEntries(
    attributes.map((attribute) => [
      attribute.id,
      toValueInput(attribute, drafts[attribute.id] ?? emptyDraft(attribute)),
    ]),
  );

const allGiven = (
  attributes: readonly Attribute[],
  drafts: Readonly<Record<string, AttributeDraft>>,
) =>
  attributes.every((attribute) => {
    const draft = drafts[attribute.id];
    return draft !== undefined && !isEmptyDraft(draft);
  });

/** §12.7 "Assign attributes": pick, mark options, then defaults for existing variants. */
export function AssignDialog(
  props: BaseProps & {
    level: Level;
    groups: readonly { id: string; name: string }[];
    context: EditorContext;
    title?: string;
    description?: string;
    /** "Create attribute" at the bottom left. */
    onCreate?: (() => void) | undefined;
    /** Off where a product of the type is open: backfilling would change it behind its form. */
    offerDefaults?: boolean;
    onAssigned?: () => void;
  },
) {
  const t = useT();
  const { type, level, client, open, offerDefaults = true } = props;
  const [search, setSearch] = useState('');
  const [inputType, setInputType] = useState('');
  const [group, setGroup] = useState('');
  const [selected, setSelected] = useState<readonly Attribute[]>([]);
  const [options, setOptions] = useState<readonly string[]>([]);
  const [step, setStep] = useState<1 | 2>(1);
  const [drafts, setDrafts] = useState<Record<string, AttributeDraft>>({});
  const [applyDefault, setApplyDefault] = useState(false);
  const list = useQuery({
    ...assignableAttributesQuery(client, client.environmentId, search, inputType, group),
    enabled: open,
  });
  const productIds = new Set(type.product_attributes.map((entry) => entry.attribute.id));
  const variantIds = new Set(type.variant_attributes.map((entry) => entry.attribute.id));
  const optionRoom = MAX_SELECTION_ATTRIBUTES - type.variant_selection_count;
  const newOptions = selected.filter((attribute) => options.includes(attribute.id));
  const needsDefaults = level === 'variant' && newOptions.length > 0 && type.product_count > 0;
  const withDefaults = selected.filter((attribute) => attribute.default_value !== null);
  const submit = async () => {
    const result = await props.run(
      () =>
        callOperation(client, productTypeAssignAttributes, {
          id: type.id,
          level,
          items: selected.map((attribute) => ({
            attribute: attribute.id,
            ...(level === 'variant' && options.includes(attribute.id)
              ? { is_variant_selection: true }
              : {}),
          })),
          ...(needsDefaults ? { default_value_for_existing: defaultsOf(newOptions, drafts) } : {}),
          ...(applyDefault ? { apply_default_to_existing: true } : {}),
        }),
      m.assignDialog.assigned,
      { count: selected.length },
    );
    if (result === undefined) return;
    props.onAssigned?.();
    props.onOpenChange(false);
  };
  const toggle = (attribute: Attribute, on: boolean) => {
    setSelected((previous) =>
      on ? [...previous, attribute] : previous.filter((entry) => entry.id !== attribute.id),
    );
    if (!on) setOptions((previous) => previous.filter((id) => id !== attribute.id));
  };
  const footer =
    step === 1 ? (
      <>
        <span className="text-muted-fg mr-auto text-sm num">
          {t(m.assignDialog.selected, { count: selected.length })}
        </span>
        <CancelButton props={props} />
        <Button
          variant="primary"
          disabled={selected.length === 0 || props.busy}
          onClick={() => {
            if (needsDefaults) setStep(2);
            else void submit();
          }}
        >
          {t(needsDefaults ? m.assignDialog.next : m.assignDialog.assign)}
        </Button>
      </>
    ) : (
      <>
        <Button
          onClick={() => {
            setStep(1);
          }}
        >
          {t(m.assignDialog.back)}
        </Button>
        <Button
          variant="primary"
          disabled={!allGiven(newOptions, drafts) || props.busy}
          onClick={() => {
            void submit();
          }}
        >
          {t(m.assignDialog.assign)}
        </Button>
      </>
    );
  return (
    <Dialog
      open={open}
      onOpenChange={props.onOpenChange}
      title={
        step === 1 ? (props.title ?? t(m.assignDialog.title)) : t(m.assignDialog.defaultsTitle)
      }
      {...(props.description === undefined ? {} : { description: props.description })}
      {...(props.onCreate && step === 1
        ? {
            footerStart: (
              <Button variant="ghost" onClick={props.onCreate}>
                {t(m.assignments.createAttribute)}
              </Button>
            ),
          }
        : {})}
      footer={footer}
    >
      {step === 1 ? (
        <div className="flex flex-col gap-3">
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Input
              aria-label={t(m.assignDialog.search)}
              placeholder={t(m.assignDialog.search)}
              value={search}
              onChange={(event) => {
                setSearch(event.target.value);
              }}
            />
            <Select
              aria-label={t(m.assignDialog.inputType)}
              value={inputType}
              onValueChange={setInputType}
              options={[
                { value: '', label: t(m.assignDialog.anyType) },
                ...INPUT_TYPE_VALUES.map((value) => ({
                  value,
                  label: t(attributesMessages.types[value]),
                })),
              ]}
            />
            <Select
              aria-label={t(m.assignDialog.group)}
              value={group}
              onValueChange={setGroup}
              options={[
                { value: '', label: t(m.assignDialog.anyGroup) },
                ...props.groups.map((entry) => ({ value: entry.id, label: entry.name })),
              ]}
            />
          </div>
          <ul className="flex flex-col" aria-label={t(m.assignDialog.title)}>
            {(list.data?.items ?? []).map((attribute) => {
              const already = productIds.has(attribute.id)
                ? m.assignDialog.alreadyProduct
                : variantIds.has(attribute.id)
                  ? m.assignDialog.alreadyVariant
                  : null;
              const checked = selected.some((entry) => entry.id === attribute.id);
              const eligible =
                level === 'variant' &&
                type.has_variants &&
                OPTION_TYPES.includes(attribute.input_type);
              const isOption = options.includes(attribute.id);
              return (
                <li
                  key={attribute.id}
                  className="border-border flex items-center gap-3 border-b py-2"
                >
                  <Checkbox
                    id={`assign-${attribute.id}`}
                    checked={checked}
                    disabled={already !== null}
                    onCheckedChange={(on) => {
                      toggle(attribute, on);
                    }}
                  />
                  <label
                    htmlFor={`assign-${attribute.id}`}
                    className="flex min-w-0 flex-1 flex-col"
                  >
                    <span className="text-sm font-medium">{attribute.name}</span>
                    <span className="text-muted-fg text-xs">
                      {already
                        ? t(already)
                        : t(m.assignDialog.usedIn, { count: attribute.assigned_type_count })}
                    </span>
                  </label>
                  <StatusBadge tone="neutral">
                    {t(attributesMessages.types[attribute.input_type])}
                  </StatusBadge>
                  {eligible && checked ? (
                    <span className="flex items-center gap-1 text-xs">
                      <Checkbox
                        id={`option-${attribute.id}`}
                        checked={isOption}
                        disabled={!isOption && options.length >= optionRoom}
                        onCheckedChange={(on) => {
                          setOptions((previous) =>
                            on
                              ? [...previous, attribute.id]
                              : previous.filter((id) => id !== attribute.id),
                          );
                        }}
                      />
                      <label htmlFor={`option-${attribute.id}`}>
                        {t(m.assignDialog.useAsOption)}
                      </label>
                    </span>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {list.isSuccess && list.data.items.length === 0 ? (
            <p className="text-muted-fg text-sm">{t(m.assignDialog.none)}</p>
          ) : null}
          {offerDefaults && type.product_count > 0 && withDefaults.length > 0 ? (
            <span className="flex items-center gap-2 text-sm">
              <Checkbox
                id="apply-default"
                checked={applyDefault}
                onCheckedChange={setApplyDefault}
              />
              <label htmlFor="apply-default">
                {t(m.assignDialog.applyDefault, { count: type.product_count })}
              </label>
            </span>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="text-muted-fg text-sm">{t(m.assignDialog.defaultsBody)}</p>
          <DefaultEditors
            attributes={newOptions}
            drafts={drafts}
            onChange={(id, draft) => {
              setDrafts((previous) => ({ ...previous, [id]: draft }));
            }}
            context={props.context}
          />
        </div>
      )}
    </Dialog>
  );
}

/** Turning an existing variant attribute into an option while variants exist (BR-F06-23). */
export function OptionOnDialog(
  props: BaseProps & { attribute: Attribute | undefined; context: EditorContext },
) {
  const t = useT();
  const { attribute, type, client } = props;
  const [draft, setDraft] = useState<AttributeDraft | null>(null);
  if (!attribute) return null;
  const value = draft ?? emptyDraft(attribute);
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t(m.optionDialog.title, { name: attribute.name })}
      description={t(m.optionDialog.body, { name: attribute.name })}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="primary"
            disabled={isEmptyDraft(value) || props.busy}
            onClick={() => {
              void props
                .run(
                  () =>
                    callOperation(client, productTypeUpdateAttributeAssignment, {
                      id: type.id,
                      attribute: attribute.id,
                      is_variant_selection: true,
                      default_value_for_existing: {
                        [attribute.id]: toValueInput(attribute, value),
                      },
                    }),
                  m.assignments.saved,
                )
                .then((result) => {
                  if (result !== undefined) props.onOpenChange(false);
                });
            }}
          >
            {t(m.optionDialog.confirm)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <span className="text-sm font-medium">{t(m.optionDialog.defaultLabel)}</span>
        <DefaultEditors
          attributes={[attribute]}
          drafts={{ [attribute.id]: value }}
          onChange={(_, next) => {
            setDraft(next);
          }}
          context={props.context}
        />
      </div>
    </Dialog>
  );
}

/** Turning an option off is refused while it tells variants apart (§12.8). */
export function OptionBlockedDialog({
  open,
  onOpenChange,
  name,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  name: string;
}) {
  const t = useT();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.optionDialog.offTitle, { name })}
      footer={
        <Button
          onClick={() => {
            onOpenChange(false);
          }}
        >
          {t(m.optionDialog.close)}
        </Button>
      }
    >
      <p role="alert" className="text-sm">
        {t(m.optionDialog.offBlocked)}
      </p>
    </Dialog>
  );
}

const isReport = (value: unknown): value is ImpactReport =>
  typeof value === 'object' && value !== null && 'affected' in value;

/** §12.8 "Remove attribute": dry run, impact, "I understand", then `confirm: true`. */
export function RemoveDialog(props: BaseProps & { entry: Assignment | null }) {
  const t = useT();
  const { entry, type, client, open } = props;
  const [understood, setUnderstood] = useState(false);
  const preview = useImpact(
    open && entry !== null,
    ['unassign', type.id, entry?.attribute.id],
    () =>
      callOperation(client, productTypeUnassignAttributes, {
        id: type.id,
        attribute_ids: [entry?.attribute.id ?? ''],
        dry_run: true,
      }),
  );
  if (!entry) return null;
  const report = isReport(preview.data) ? preview.data : undefined;
  const count = report ? Math.max(report.affected.products, report.affected.variants) : 0;
  const needsConsent = count > 0;
  return (
    <Dialog
      open={open}
      onOpenChange={props.onOpenChange}
      title={t(m.removeDialog.title, { name: entry.attribute.name })}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="danger"
            disabled={
              !preview.isSuccess ||
              report?.blocked === true ||
              (needsConsent && !understood) ||
              props.busy
            }
            onClick={() => {
              void props
                .run(() =>
                  callOperation(client, productTypeUnassignAttributes, {
                    id: type.id,
                    attribute_ids: [entry.attribute.id],
                    confirm: true,
                  }),
                )
                .then((result) => {
                  if (result !== undefined) props.onOpenChange(false);
                });
            }}
          >
            {t(m.removeDialog.confirm)}
          </Button>
        </>
      }
    >
      <ImpactBody loading={preview.isPending} error={preview.error}>
        <div className="flex flex-col gap-3">
          <p className="text-sm">
            {t(m.removeDialog.body, {
              name: entry.attribute.name,
              type: type.name,
              count: report?.affected.products ?? 0,
            })}
          </p>
          <ImpactSummary report={report} />
          {needsConsent ? (
            <span className="flex items-center gap-2 text-sm">
              <Checkbox
                id="remove-understand"
                checked={understood}
                onCheckedChange={setUnderstood}
              />
              <label htmlFor="remove-understand">{t(m.removeDialog.understand)}</label>
            </span>
          ) : null}
        </div>
      </ImpactBody>
    </Dialog>
  );
}

/** §12.8 "Move to … level": the impact, and for variant → product the strategy. */
export function MoveDialog(props: BaseProps & { entry: Assignment | null; to: Level }) {
  const t = useT();
  const strategyId = useId();
  const { entry, type, client, open, to } = props;
  const [strategy, setStrategy] =
    useState<(typeof MOVE_STRATEGY_VALUES)[number]>('require_identical');
  const preview = useImpact(
    open && entry !== null,
    ['move', type.id, entry?.attribute.id, to],
    () =>
      callOperation(client, productTypeMoveAttributeLevel, {
        id: type.id,
        attribute: entry?.attribute.id ?? '',
        to,
        dry_run: true,
      }),
  );
  if (!entry) return null;
  const report = isReport(preview.data) ? preview.data : undefined;
  return (
    <Dialog
      open={open}
      onOpenChange={props.onOpenChange}
      title={t(m.moveDialog.title, { name: entry.attribute.name })}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="primary"
            disabled={!preview.isSuccess || report?.blocked === true || props.busy}
            onClick={() => {
              void props
                .run(
                  () =>
                    callOperation(client, productTypeMoveAttributeLevel, {
                      id: type.id,
                      attribute: entry.attribute.id,
                      to,
                      ...(to === 'product' ? { strategy } : {}),
                      confirm: true,
                    }),
                  m.assignments.saved,
                )
                .then((result) => {
                  if (result !== undefined) props.onOpenChange(false);
                });
            }}
          >
            {t(m.moveDialog.confirm)}
          </Button>
        </>
      }
    >
      <ImpactBody loading={preview.isPending} error={preview.error}>
        <div className="flex flex-col gap-3">
          {to === 'variant' ? (
            <p className="text-sm">
              {t(m.moveDialog.toVariant, {
                name: entry.attribute.name,
                products: report?.affected.products ?? 0,
                variants: report?.affected.variants ?? 0,
              })}
            </p>
          ) : (
            <div className="flex flex-col gap-2">
              <span id={strategyId} className="text-sm font-medium">
                {t(m.moveDialog.strategy)}
              </span>
              <RadioGroup
                aria-labelledby={strategyId}
                value={strategy}
                onValueChange={(next) => {
                  setStrategy(next as typeof strategy);
                }}
              >
                {MOVE_STRATEGY_VALUES.map((value) => (
                  <span key={value} className="flex items-center gap-2 text-sm">
                    <RadioGroupItem id={`strategy-${value}`} value={value} />
                    <label htmlFor={`strategy-${value}`}>{t(m.moveDialog.strategies[value])}</label>
                  </span>
                ))}
              </RadioGroup>
            </div>
          )}
          <ImpactSummary report={report} />
        </div>
      </ImpactBody>
    </Dialog>
  );
}

/** "Create attribute" from the type editor: name and input type, then assigned at once (§12.6). */
export function CreateAttributeDialog(
  props: BaseProps & { level: Level; description?: string; onAssigned?: () => void },
) {
  const t = useT();
  const { type, client, level } = props;
  const [name, setName] = useState('');
  const [inputType, setInputType] = useState<(typeof INPUT_TYPE_VALUES)[number]>('dropdown');
  const submit = async () => {
    const created = await props.run(() =>
      callOperation(client, attributeCreate, {
        attribute_type: 'product_type',
        input_type: inputType,
        name: name.trim(),
      }),
    );
    if (!created) return;
    const assigned = await props.run(
      () =>
        callOperation(client, productTypeAssignAttributes, {
          id: type.id,
          level,
          items: [{ attribute: created.id }],
        }),
      m.assignDialog.assigned,
      { count: 1 },
    );
    if (assigned === undefined) return;
    props.onAssigned?.();
    props.onOpenChange(false);
  };
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t(m.createAttribute.title)}
      {...(props.description === undefined ? {} : { description: props.description })}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="primary"
            disabled={name.trim() === '' || props.busy}
            onClick={() => {
              void submit();
            }}
          >
            {t(m.createAttribute.submit)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <label htmlFor="new-attribute-name" className="text-sm font-medium">
            {t(m.createAttribute.name)}
          </label>
          <Input
            id="new-attribute-name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="new-attribute-type" className="text-sm font-medium">
            {t(m.createAttribute.inputType)}
          </label>
          <Select
            id="new-attribute-type"
            value={inputType}
            onValueChange={(next) => {
              setInputType(next as typeof inputType);
            }}
            options={INPUT_TYPE_VALUES.map((value) => ({
              value,
              label: t(attributesMessages.types[value]),
            }))}
          />
        </div>
      </div>
    </Dialog>
  );
}

/** "Delete…" in the header menu: blocked while products use the type (§12.8). */
export function DeleteTypeDialog(props: BaseProps & { onDeleted: () => void }) {
  const t = useT();
  const { type, client } = props;
  const blocked = type.product_count > 0;
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t(m.deleteDialog.title)}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="danger"
            disabled={blocked || props.busy}
            onClick={() => {
              void props
                .run(() => callOperation(client, productTypeDelete, { id: type.id }))
                .then((result) => {
                  if (result !== undefined) {
                    props.onOpenChange(false);
                    props.onDeleted();
                  }
                });
            }}
          >
            {t(m.deleteDialog.confirm)}
          </Button>
        </>
      }
    >
      {blocked ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.deleteDialog.blocked, { count: type.product_count })}
        </p>
      ) : (
        <p className="text-sm">{t(m.deleteDialog.body, { name: type.name })}</p>
      )}
    </Dialog>
  );
}

/** "Duplicate" in the header menu: a name, then the copy opens (§12.8). */
export function DuplicateDialog(props: BaseProps & { onDuplicated: (id: string) => void }) {
  const t = useT();
  const { type, client } = props;
  const [name, setName] = useState(() => t(m.duplicateDialog.copyName, { name: type.name }));
  return (
    <Dialog
      open={props.open}
      onOpenChange={props.onOpenChange}
      title={t(m.duplicateDialog.title)}
      footer={
        <>
          <CancelButton props={props} />
          <Button
            variant="primary"
            disabled={name.trim() === '' || props.busy}
            onClick={() => {
              void props
                .run(() =>
                  callOperation(client, productTypeDuplicate, { id: type.id, name: name.trim() }),
                )
                .then((copy) => {
                  if (copy) {
                    props.onOpenChange(false);
                    props.onDuplicated(copy.id);
                  }
                });
            }}
          >
            {t(m.duplicateDialog.confirm)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-1">
        <label htmlFor="duplicate-name" className="text-sm font-medium">
          {t(m.duplicateDialog.name)}
        </label>
        <Input
          id="duplicate-name"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
          }}
        />
      </div>
    </Dialog>
  );
}
