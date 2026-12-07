import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import type { Product } from '@commerce/contracts';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../../shared/i18n';
import { useDebounced } from '../../../../shared/inputs';
import { Button, Checkbox, Dialog, Input, Select, StatusBadge } from '../../../../shared/ui';
import { productChangeType, type ChangeTypeImpact } from '../../api/catalog-contracts';
import { attributeValuesQuery, productTypeQuery, productTypesQuery } from '../../api/queries';
import { editorMessages } from '../../lib/editor-messages';
import { productMessages } from '../../lib/messages';

const m = editorMessages.changeType;

type Kind = Product['product_type']['kind'];

/** BR-F07-47: the kinds a product of each kind may move to (the server enforces the same). */
const KIND_CHANGES: Record<Kind, readonly Kind[]> = {
  standard: ['standard', 'digital', 'service'],
  digital: ['standard', 'digital', 'service'],
  service: ['standard', 'digital', 'service'],
  gift_card: ['gift_card'],
  bundle: ['bundle'],
};

/** Chosen values for missing selection cells: `<variant>|<attribute>` → value id. */
type Mapping = Record<string, string>;
const cellKey = (variant: string, attribute: string) => `${variant}|${attribute}`;

type ChangeTypeDialogProps = {
  client: ApiClientOptions;
  product: Product;
  onClose: () => void;
  onChanged: (product: Product, revertedToDraft: boolean) => void;
};

const STEP_NAME = { 1: m.steps.type, 2: m.steps.impact, 3: m.steps.confirm } as const;

/** Step 1: the product types, with the ones this product cannot move to disabled with a reason. */
function TypeStep({
  client,
  product,
  onPick,
}: {
  client: ApiClientOptions;
  product: Product;
  onPick: (id: string, name: string) => void;
}) {
  const t = useT();
  const { api } = useRouter().options.context;
  const [text, setText] = useState('');
  const search = useDebounced(text.trim(), 250);
  const types = useQuery(productTypesQuery(api, client.environmentId ?? '', search));
  const from = product.product_type.kind;
  const items = types.data?.items ?? [];
  const reasonOf = (type: (typeof items)[number]) => {
    if (type.id === product.product_type.id) return t(m.current);
    if (!KIND_CHANGES[from].includes(type.kind)) {
      return t(m.kindBlocked, {
        from: t(productMessages.kind[from]),
        to: t(productMessages.kind[type.kind]),
      });
    }
    if (!type.has_variants && product.variants_count > 1) {
      return t(m.tooManyVariants, { count: product.variants_count });
    }
    return null;
  };
  return (
    <div className="flex flex-col gap-3">
      <Input
        type="search"
        aria-label={t(m.search)}
        placeholder={t(m.search)}
        value={text}
        onChange={(event) => {
          setText(event.target.value);
        }}
      />
      {types.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.loadFailed)}
        </p>
      ) : null}
      {types.isSuccess && items.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.none)}</p>
      ) : null}
      <ul aria-label={t(m.steps.type)} className="flex flex-col gap-1">
        {items.map((type) => {
          const reason = reasonOf(type);
          return (
            <li key={type.id}>
              <Button
                type="button"
                variant="ghost"
                disabled={reason !== null}
                className="h-auto w-full justify-start py-2 text-left"
                onClick={() => {
                  onPick(type.id, type.name);
                }}
              >
                <span className="flex flex-1 flex-col">
                  <span className="font-medium">{type.name}</span>
                  {reason === null ? null : (
                    <span className="text-muted-fg text-xs font-normal">{reason}</span>
                  )}
                </span>
                {type.kind === 'standard' ? null : (
                  <StatusBadge tone="info">{t(productMessages.kind[type.kind])}</StatusBadge>
                )}
              </Button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One editable cell of the selection table: the values of the attribute. */
function ValuePicker({
  client,
  attribute,
  label,
  value,
  onChange,
}: {
  client: ApiClientOptions;
  attribute: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const values = useQuery(attributeValuesQuery(client, client.environmentId ?? '', attribute));
  const options = (values.data?.items ?? [])
    .filter((item) => !item.is_archived)
    .map((item) => ({ value: item.id, label: item.name }));
  return (
    <Select
      aria-label={label}
      value={value}
      onValueChange={onChange}
      options={options}
      disabled={!values.isSuccess}
    />
  );
}

function Section({
  title,
  tone,
  children,
}: {
  title: string;
  tone: 'ok' | 'bad' | 'warn' | 'neutral';
  children: ReactNode;
}) {
  return (
    <section className="border-border flex flex-col gap-2 rounded-md border p-3">
      <h3 className="flex items-center gap-2 text-sm font-medium">
        <StatusBadge tone={tone}>{title}</StatusBadge>
      </h3>
      {children}
    </section>
  );
}

/** Step 2: what the dry run reports, and the values for the new selection attributes. */
function ImpactStep({
  client,
  product,
  typeId,
  impact,
  mapping,
  onMap,
}: {
  client: ApiClientOptions;
  product: Product;
  typeId: string;
  impact: ChangeTypeImpact;
  mapping: Mapping;
  onMap: (cells: Mapping) => void;
}) {
  const t = useT();
  const type = useQuery(productTypeQuery(client, client.environmentId ?? '', typeId));
  const names = new Map(
    (type.data?.variant_attributes ?? []).map((item) => [item.attribute.id, item.attribute.name]),
  );
  const attributes = [...new Set(impact.selection.map((cell) => cell.attribute))];
  const variants = product.variants.filter((variant) =>
    impact.selection.some((cell) => cell.variant === variant.id),
  );
  const colliding = new Set(impact.signature_collisions.flat());
  const kept = [...impact.product_attributes_kept, ...impact.variant_attributes_kept];
  const other = [
    impact.shipping_change.from !== impact.shipping_change.to
      ? t(impact.shipping_change.to ? m.shippingOn : m.shippingOff)
      : null,
    impact.tax_class_change ? t(m.taxClass) : null,
    impact.kind_change
      ? t(m.kindChange, { to: t(productMessages.kind[impact.kind_change.to as Kind]) })
      : null,
    impact.digital_content_to_remove > 0
      ? t(m.digitalContent, { count: impact.digital_content_to_remove })
      : null,
  ].filter((line): line is string => line !== null);
  const attributeName = (id: string) => names.get(id) ?? id;
  const missingOf = (attribute: string) =>
    impact.selection.filter((cell) => cell.attribute === attribute && cell.status !== 'kept');
  return (
    <div className="flex flex-col gap-3 text-sm">
      <Section title={t(m.kept)} tone="ok">
        {kept.length === 0 ? (
          <p className="text-muted-fg">{t(m.keptNone)}</p>
        ) : (
          <ul className="flex flex-wrap gap-2">
            {kept.map((item) => (
              <li key={item.attribute}>{item.name}</li>
            ))}
          </ul>
        )}
      </Section>
      {impact.removed_value_count > 0 ? (
        <Section title={t(m.removed)} tone="bad">
          <ul className="list-disc pl-5">
            {impact.product_attributes_removed.map((item) => (
              <li key={item.attribute}>
                {item.value_preview === null
                  ? item.name
                  : t(m.removedPreview, { name: item.name, value: item.value_preview })}
              </li>
            ))}
            {impact.variant_attributes_removed.map((item) => (
              <li key={item.attribute}>
                {t(m.removedVariants, { name: item.name, count: item.variants_with_value })}
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
      {impact.product_attributes_missing_required.length > 0 ? (
        <Section title={t(m.required)} tone="warn">
          <ul className="list-disc pl-5">
            {impact.product_attributes_missing_required.map((item) => (
              <li key={item.attribute}>{item.name}</li>
            ))}
          </ul>
          <p className="text-muted-fg text-xs">{t(m.requiredHint)}</p>
        </Section>
      ) : null}
      {attributes.length > 0 ? (
        <Section title={t(m.selection)} tone="neutral">
          <table className="w-full text-left text-sm">
            <thead>
              <tr>
                <th className="py-1 font-medium">{t(m.variant)}</th>
                {attributes.map((attribute) => (
                  <th key={attribute} className="py-1 font-medium">
                    <span className="flex flex-col gap-1">
                      {attributeName(attribute)}
                      {missingOf(attribute).length > 1 ? (
                        <ValuePicker
                          client={client}
                          attribute={attribute}
                          label={t(m.applyAll, { attribute: attributeName(attribute) })}
                          value=""
                          onChange={(value) => {
                            onMap(
                              Object.fromEntries(
                                missingOf(attribute).map((cell) => [
                                  cellKey(cell.variant, attribute),
                                  value,
                                ]),
                              ),
                            );
                          }}
                        />
                      ) : null}
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {variants.map((variant) => (
                <tr
                  key={variant.id}
                  className={colliding.has(variant.id) ? 'bg-bad-bg' : undefined}
                >
                  <td className="py-1">
                    <span className="flex flex-col">
                      {variant.display_name}
                      {colliding.has(variant.id) ? (
                        <span className="text-bad-fg text-xs">{t(m.collision)}</span>
                      ) : null}
                    </span>
                  </td>
                  {attributes.map((attribute) => {
                    const cell = impact.selection.find(
                      (item) => item.variant === variant.id && item.attribute === attribute,
                    );
                    if (cell?.status === 'kept') {
                      return (
                        <td key={attribute} className="py-1">
                          {cell.value}
                        </td>
                      );
                    }
                    return (
                      <td key={attribute} className="py-1">
                        <ValuePicker
                          client={client}
                          attribute={attribute}
                          label={t(m.pickValue, {
                            attribute: attributeName(attribute),
                            variant: variant.display_name,
                          })}
                          value={mapping[cellKey(variant.id, attribute)] ?? ''}
                          onChange={(value) => {
                            onMap({ [cellKey(variant.id, attribute)]: value });
                          }}
                        />
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {impact.selection.some((cell) => cell.status === 'missing') ? (
            <p className="text-warn-fg text-xs">{t(m.missing)}</p>
          ) : null}
          {impact.signature_collisions.length > 0 ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(m.collisions)}
            </p>
          ) : null}
        </Section>
      ) : null}
      <Section title={t(m.other)} tone="neutral">
        {other.length === 0 ? (
          <p className="text-muted-fg">{t(m.noOther)}</p>
        ) : (
          <ul className="list-disc pl-5">
            {other.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  );
}

/** The "Change product type" wizard (§12.5): new type, impact review (dry run), confirmation. */
export function ChangeTypeDialog({ client, product, onClose, onChanged }: ChangeTypeDialogProps) {
  const t = useT();
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [target, setTarget] = useState<{ id: string; name: string } | null>(null);
  const [mapping, setMapping] = useState<Mapping>({});
  const [understood, setUnderstood] = useState(false);

  const input = (typeId: string, cells: Mapping, dryRun: boolean) => ({
    product: product.id,
    product_type: typeId,
    selection_value_mapping: Object.entries(cells)
      .filter(([, value]) => value !== '')
      .map(([key, value]) => {
        const [variant = '', attribute = ''] = key.split('|');
        return { attribute, variant, value };
      }),
    dry_run: dryRun,
    confirm: !dryRun,
  });
  const preview = useMutation({
    mutationFn: (args: { typeId: string; cells: Mapping }) =>
      callOperation(client, productChangeType, input(args.typeId, args.cells, true)),
  });
  const apply = useMutation({
    mutationFn: () =>
      callOperation(client, productChangeType, input(target?.id ?? '', mapping, false)),
    onSuccess: (result) => {
      if (result.product) {
        onChanged(
          result.product,
          (result.warnings ?? []).some((warning) => warning.code === 'STATUS_REVERTED_TO_DRAFT'),
        );
      }
    },
  });

  const impact = preview.data?.impact;
  const blocked =
    impact === undefined ||
    preview.isPending ||
    impact.selection.some((cell) => cell.status === 'missing') ||
    impact.signature_collisions.length > 0;
  const deleting = impact?.removed_value_count ?? 0;
  const needsConsent = deleting > 0 || (impact?.digital_content_to_remove ?? 0) > 0;
  const error = apply.error ?? preview.error;

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="large"
      title={t(m.title)}
      description={t(m.stepOf, { step, name: t(STEP_NAME[step]) })}
      footer={
        <>
          <Button type="button" onClick={onClose}>
            {t(m.cancel)}
          </Button>
          {step > 1 ? (
            <Button
              type="button"
              onClick={() => {
                setStep(step === 3 ? 2 : 1);
                setUnderstood(false);
              }}
            >
              {t(m.back)}
            </Button>
          ) : null}
          {step === 2 ? (
            <Button
              type="button"
              variant="primary"
              disabled={blocked}
              onClick={() => {
                setStep(3);
              }}
            >
              {t(m.next)}
            </Button>
          ) : null}
          {step === 3 ? (
            <Button
              type="button"
              variant="primary"
              disabled={apply.isPending || (needsConsent && !understood)}
              onClick={() => {
                apply.mutate();
              }}
            >
              {t(m.confirm)}
            </Button>
          ) : null}
        </>
      }
    >
      {step === 1 ? (
        <TypeStep
          client={client}
          product={product}
          onPick={(id, name) => {
            setTarget({ id, name });
            setMapping({});
            setStep(2);
            preview.mutate({ typeId: id, cells: {} });
          }}
        />
      ) : null}
      {step === 2 && preview.isPending ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.checking)}
        </p>
      ) : null}
      {step === 2 && impact && target ? (
        <ImpactStep
          client={client}
          product={product}
          typeId={target.id}
          impact={impact}
          mapping={mapping}
          onMap={(cells) => {
            const next = { ...mapping, ...cells };
            setMapping(next);
            preview.mutate({ typeId: target.id, cells: next });
          }}
        />
      ) : null}
      {step === 3 && impact && target ? (
        <div className="flex flex-col gap-3 text-sm">
          <p>{t(m.summary, { from: product.product_type.name, to: target.name })}</p>
          {needsConsent ? (
            <label className="flex items-center gap-2 font-medium">
              <Checkbox checked={understood} onCheckedChange={setUnderstood} />
              {t(m.understand, { count: deleting })}
            </label>
          ) : (
            <p className="text-muted-fg">{t(m.nothingDeleted)}</p>
          )}
        </div>
      ) : null}
      {error ? (
        <p role="alert" className="text-bad-fg mt-2 text-xs">
          {error instanceof ApiRequestError ? error.message : t(m.failed)}
        </p>
      ) : null}
    </Dialog>
  );
}
