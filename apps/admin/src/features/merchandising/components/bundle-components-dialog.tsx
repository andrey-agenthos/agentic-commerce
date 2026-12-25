import { callOperation } from '@commerce/api-client';
import {
  bundleSetComponents,
  MAX_BUNDLE_COMPONENTS,
  type BundleChoiceGroup,
  type BundleComponent,
  type BundleDefinition,
} from '@commerce/contracts';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Button, Checkbox, Dialog, Input, Select } from '../../../shared/ui';
import { useBundleSave, type BundleChannel, type Client } from '../api/bundle-queries';
import { variantSearch } from '../api/placement-queries';
import {
  componentInput,
  componentIssue,
  draftOf,
  newDraft,
  type ComponentDraft,
} from '../lib/bundle-form';
import { bundleMessages as m } from '../lib/bundle-messages';

const ISSUES = {
  quantity: m.components.quantityInvalid,
  weight: m.components.weightInvalid,
  delta: m.components.deltaInvalid,
};

/** The items of one bundle variant: products and choice groups with quantities (§12.2 Components). */
export function BundleComponentsDialog({
  client,
  bundleVariant,
  components,
  definition,
  groups,
  channels,
  nameOf,
  skuOf,
  onSaved,
  onClose,
}: {
  client: Client;
  bundleVariant: { id: string; name: string };
  components: readonly BundleComponent[];
  definition: BundleDefinition;
  groups: readonly BundleChoiceGroup[];
  channels: readonly BundleChannel[];
  nameOf: (variantId: string) => string;
  skuOf: (variantId: string) => string | null;
  onSaved: () => void;
  onClose: () => void;
}) {
  const t = useT();
  const [rows, setRows] = useState(() => components.map(draftOf));
  /** Names of the products added in this dialog. */
  const [added, setAdded] = useState<Record<string, PickerOption>>({});
  const { run, problem, setProblem, busy } = useBundleSave(() => {
    onSaved();
    onClose();
  });
  const manual = definition.allocation_method === 'manual_weight';
  const fixedPrice = definition.price_strategy === 'fixed_price';
  const full = rows.length >= MAX_BUNDLE_COMPONENTS;
  const freeGroups = groups.filter((group) => !rows.some((row) => row.key === group.id));

  const labelOf = (row: ComponentDraft) =>
    row.kind === 'group'
      ? t(m.components.group, { name: groups.find((group) => group.id === row.key)?.name ?? '' })
      : (added[row.key]?.label ?? nameOf(row.key));
  const patch = (key: string, next: Partial<ComponentDraft>) => {
    setRows((previous) => previous.map((row) => (row.key === key ? { ...row, ...next } : row)));
  };
  const move = (index: number, by: -1 | 1) => {
    setRows((previous) => {
      const next = [...previous];
      const [row] = next.splice(index, 1);
      if (row) next.splice(index + by, 0, row);
      return next;
    });
  };
  const save = () => {
    const issue = componentIssue(rows, manual);
    if (rows.length === 0) setProblem(t(m.components.empty));
    else if (issue) setProblem(t(ISSUES[issue]));
    else {
      void run(() =>
        callOperation(client, bundleSetComponents, {
          bundle_variant_id: bundleVariant.id,
          components: rows.map(componentInput),
        }),
      );
    }
  };

  return (
    <Dialog
      open
      variant="wide"
      title={t(m.components.dialogTitle, { name: bundleVariant.name })}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      footer={
        <>
          <Button onClick={onClose}>{t(m.cancel)}</Button>
          <Button variant="primary" disabled={busy} onClick={save}>
            {t(m.save)}
          </Button>
        </>
      }
    >
      <div className="flex min-h-72 flex-col gap-4 px-1 pb-1">
        {rows.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.components.empty)}</p>
        ) : (
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg text-left text-xs">
                <th className="py-1 font-normal">{t(m.components.itemHead)}</th>
                <th className="w-24 px-2 font-normal">{t(m.components.quantityHead)}</th>
                {manual ? (
                  <th className="w-24 px-2 font-normal">{t(m.components.weightHead)}</th>
                ) : null}
                <th className="px-2 font-normal">{t(m.components.optional)}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((row, index) => {
                const name = labelOf(row);
                return (
                  <tr key={row.key} className="border-border border-t align-top">
                    <td className="py-2 pr-2">
                      {name}
                      {row.kind === 'group' ? null : (
                        <span className="text-muted-fg ml-2 font-mono text-xs">
                          {added[row.key]?.secondary ?? skuOf(row.key)}
                        </span>
                      )}
                    </td>
                    <td className="p-2">
                      <Input
                        aria-label={t(m.components.quantity, { name })}
                        inputMode="numeric"
                        value={row.quantity}
                        onChange={(event) => {
                          patch(row.key, { quantity: event.target.value });
                        }}
                      />
                    </td>
                    {manual ? (
                      <td className="p-2">
                        <Input
                          aria-label={t(m.components.weight, { name })}
                          inputMode="decimal"
                          value={row.weight}
                          onChange={(event) => {
                            patch(row.key, { weight: event.target.value });
                          }}
                        />
                      </td>
                    ) : null}
                    <td className="p-2">
                      <div className="flex flex-col gap-2">
                        <Checkbox
                          aria-label={`${t(m.components.optional)}: ${name}`}
                          checked={row.optional}
                          onCheckedChange={(checked) => {
                            patch(row.key, { optional: checked });
                          }}
                        />
                        {row.optional ? (
                          <label className="flex items-center gap-2">
                            <Checkbox
                              checked={row.selected}
                              onCheckedChange={(checked) => {
                                patch(row.key, { selected: checked });
                              }}
                            />
                            {t(m.components.selected)}
                          </label>
                        ) : null}
                        {row.optional && fixedPrice
                          ? channels.map((channel) => (
                              <label key={channel.id} className="flex flex-col gap-1 text-xs">
                                {t(m.components.delta, {
                                  name,
                                  channel: `${channel.name}, ${channel.currency}`,
                                })}
                                <Input
                                  value={row.deltas[channel.id] ?? ''}
                                  onChange={(event) => {
                                    patch(row.key, {
                                      deltas: { ...row.deltas, [channel.id]: event.target.value },
                                    });
                                  }}
                                />
                              </label>
                            ))
                          : null}
                      </div>
                    </td>
                    <td className="py-2">
                      <div className="flex justify-end gap-1">
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t(m.components.up, { name })}
                          disabled={index === 0}
                          onClick={() => {
                            move(index, -1);
                          }}
                        >
                          <ArrowUp className="size-4" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t(m.components.down, { name })}
                          disabled={index === rows.length - 1}
                          onClick={() => {
                            move(index, 1);
                          }}
                        >
                          <ArrowDown className="size-4" aria-hidden />
                        </Button>
                        <Button
                          variant="ghost"
                          size="sm"
                          aria-label={t(m.remove, { name })}
                          onClick={() => {
                            setRows((previous) => previous.filter((item) => item.key !== row.key));
                          }}
                        >
                          <X className="size-4" aria-hidden />
                        </Button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
        {full ? (
          <p className="text-muted-fg text-sm">
            {t(m.components.max, { max: MAX_BUNDLE_COMPONENTS })}
          </p>
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="flex flex-col gap-1 text-sm">
              <span>{t(m.components.add)}</span>
              <EntityPicker
                label={t(m.components.add)}
                value={[]}
                queryKey={[
                  'variant.list',
                  client.environmentId,
                  'bundle-picker',
                  bundleVariant.id,
                  rows.map((row) => row.key),
                ]}
                search={async (query, signal) => {
                  const found = await variantSearch(client, client.environmentId)(query, signal);
                  const taken = new Set([bundleVariant.id, ...rows.map((row) => row.key)]);
                  return found.filter((option) => !taken.has(option.id));
                }}
                onChange={([option]) => {
                  if (!option) return;
                  setAdded((previous) => ({ ...previous, [option.id]: option }));
                  setRows((previous) => [...previous, newDraft('variant', option.id)]);
                }}
              />
            </div>
            {freeGroups.length === 0 ? null : (
              <div className="flex flex-col gap-1 text-sm">
                <span>{t(m.components.addGroup)}</span>
                <Select
                  aria-label={t(m.components.addGroup)}
                  value=""
                  onValueChange={(groupId) => {
                    if (groupId !== '')
                      setRows((previous) => [...previous, newDraft('group', groupId)]);
                  }}
                  options={[
                    { value: '', label: t(m.components.pickGroup) },
                    ...freeGroups.map((group) => ({ value: group.id, label: group.name })),
                  ]}
                />
              </div>
            )}
          </div>
        )}
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
