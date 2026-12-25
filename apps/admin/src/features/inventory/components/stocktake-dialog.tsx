import { callOperation } from '@commerce/api-client';
import {
  stocktakeCreate,
  stocktakeStart,
  stocktakeUpdate,
  type Stocktake,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import {
  dateInZone,
  EntityPicker,
  instantFromWallTime,
  type PickerOption,
} from '../../../shared/inputs';
import {
  Button,
  DatePicker,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { productTypeSearch, variantSearch } from '../api/count-queries';
import { useInventory } from '../hooks/use-inventory';
import { apiMessage } from '../lib/api-message';
import { stocktakeMessages as m } from '../lib/stocktake-messages';

type StocktakeDialogProps = {
  /** The draft to edit, with the names of what its scope points at. */
  edited?: { take: Stocktake; variants: PickerOption[]; types: PickerOption[] };
  /** Prefilled from a selection of stock rows (§12.4). */
  initial?: { warehouseId: string; variants: PickerOption[] };
  onClose: () => void;
  onSaved: (take: Stocktake) => void;
};

/** §12.9 what to count and how; the lines are fixed when counting starts. */
export function StocktakeDialog({ edited, initial, onClose, onSaved }: StocktakeDialogProps) {
  const t = useT();
  const id = useId();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { client, warehouses, warehouseName, dashboard } = useInventory();
  const timeZone = dashboard.store_settings.timezone;
  const take = edited?.take;
  const scope = take?.scope;
  const [warehouseId, setWarehouseId] = useState(take?.warehouse_id ?? initial?.warehouseId ?? '');
  const [name, setName] = useState(take?.name ?? '');
  const [blind, setBlind] = useState(take?.is_blind ?? true);
  const [zero, setZero] = useState(take?.include_zero_stock ?? false);
  const [type, setType] = useState<'full' | 'partial'>(
    scope?.type ?? (initial ? 'partial' : 'full'),
  );
  const [bins, setBins] = useState((scope?.bin_prefixes ?? []).join(', '));
  const [types, setTypes] = useState<PickerOption[]>(edited?.types ?? []);
  const [variants, setVariants] = useState<PickerOption[]>(
    edited?.variants ?? initial?.variants ?? [],
  );
  const [since, setSince] = useState(
    scope?.only_with_movements_since
      ? dateInZone(new Date(scope.only_with_movements_since), timeZone)
      : '',
  );
  const [note, setNote] = useState(take?.note ?? '');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const save = async (start: boolean) => {
    const prefixes = bins
      .split(',')
      .map((part) => part.trim())
      .filter((part) => part !== '');
    if (type === 'partial' && prefixes.length + types.length + variants.length === 0) {
      setProblem(t(m.form.scopeRequired));
      return;
    }
    const from = since === '' ? null : instantFromWallTime(`${since}T00:00`, timeZone);
    const body = {
      name: name.trim(),
      is_blind: blind,
      include_zero_stock: zero,
      note: note.trim() === '' ? null : note.trim(),
      scope: {
        type,
        ...(type === 'partial'
          ? {
              bin_prefixes: prefixes,
              variant_ids: variants.map((item) => item.id),
              product_type_ids: types.map((item) => item.id),
            }
          : {}),
        ...(from ? { only_with_movements_since: from.toISOString() } : {}),
      },
    };
    setBusy(true);
    setProblem(null);
    try {
      let saved: Stocktake;
      if (take) {
        saved = await callOperation(client, stocktakeUpdate, { id: take.id, ...body });
        show({ message: t(m.form.saved, { number: saved.number }) });
      } else {
        const made = await callOperation(client, stocktakeCreate, {
          warehouse_id: warehouseId,
          ...body,
        });
        saved = made;
        show({
          message: t(m.form.created, { number: made.number, count: made.estimated_line_count }),
        });
        if (start) {
          try {
            saved = await callOperation(client, stocktakeStart, { id: made.id });
          } catch (error) {
            // The draft exists: its page opens, where the scope can be changed and started.
            show({ message: apiMessage(error, t(m.page.failed)), durationMs: 10_000 });
          }
        }
      }
      await queryClient.invalidateQueries();
      onSaved(saved);
    } catch (error) {
      setProblem(apiMessage(error, t(m.form.failed)));
      setBusy(false);
    }
  };
  const ready = !busy && warehouseId !== '' && name.trim() !== '';

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      variant="large"
      title={take ? t(m.form.editTitle, { number: take.number }) : t(m.form.createTitle)}
      footer={
        take ? (
          <Button variant="primary" disabled={!ready} onClick={() => void save(false)}>
            {t(m.form.save)}
          </Button>
        ) : (
          <>
            <Button disabled={!ready} onClick={() => void save(false)}>
              {t(m.form.saveDraft)}
            </Button>
            <Button variant="primary" disabled={!ready} onClick={() => void save(true)}>
              {t(m.form.start)}
            </Button>
          </>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-warehouse`}>{t(m.form.warehouse)}</label>
            {take ? (
              <p id={`${id}-warehouse`}>{warehouseName(warehouseId)}</p>
            ) : (
              <Select
                id={`${id}-warehouse`}
                value={warehouseId}
                onValueChange={setWarehouseId}
                placeholder={t(m.form.choose)}
                options={warehouses
                  .filter((item) => item.is_active)
                  .map((item) => ({ value: item.id, label: item.name }))}
              />
            )}
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor={`${id}-name`}>{t(m.form.name)}</label>
            <Input
              id={`${id}-name`}
              maxLength={200}
              value={name}
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </div>
        </div>
        <div className="flex items-start gap-3">
          <Switch
            id={`${id}-blind`}
            checked={blind}
            onCheckedChange={setBlind}
            aria-describedby={`${id}-blind-help`}
          />
          <div>
            <label htmlFor={`${id}-blind`}>{t(m.form.blind)}</label>
            <p id={`${id}-blind-help`} className="text-muted-fg text-xs">
              {t(m.form.blindHelp)}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-3">
          <Switch id={`${id}-zero`} checked={zero} onCheckedChange={setZero} />
          <label htmlFor={`${id}-zero`}>{t(m.form.zero)}</label>
        </div>
        <div className="flex flex-col gap-2">
          <span id={`${id}-scope`}>{t(m.form.scope)}</span>
          <RadioGroup
            aria-labelledby={`${id}-scope`}
            value={type}
            onValueChange={(value) => {
              setType(value === 'partial' ? 'partial' : 'full');
            }}
          >
            {(['full', 'partial'] as const).map((value) => (
              <div key={value} className="flex items-center gap-2">
                <RadioGroupItem id={`${id}-${value}`} value={value} />
                <label htmlFor={`${id}-${value}`}>{t(m.scope[value])}</label>
              </div>
            ))}
          </RadioGroup>
        </div>
        {type === 'partial' ? (
          <div className="border-border flex flex-col gap-3 border-l pl-4">
            <p className="text-muted-fg text-xs">{t(m.form.partialHelp)}</p>
            <div className="flex flex-col gap-1">
              <label htmlFor={`${id}-bins`}>{t(m.form.bins)}</label>
              <Input
                id={`${id}-bins`}
                aria-describedby={`${id}-bins-help`}
                value={bins}
                onChange={(event) => {
                  setBins(event.target.value);
                }}
              />
              <p id={`${id}-bins-help`} className="text-muted-fg text-xs">
                {t(m.form.binsHelp)}
              </p>
            </div>
            <div className="flex flex-col gap-1">
              <span>{t(m.form.types)}</span>
              <EntityPicker
                multiple
                label={t(m.form.types)}
                value={types}
                onChange={setTypes}
                queryKey={['stocktake-product-types', client.environmentId]}
                search={productTypeSearch(client)}
              />
            </div>
            <div className="flex flex-col gap-1">
              <span>{t(m.form.variants)}</span>
              <EntityPicker
                multiple
                label={t(m.form.variants)}
                value={variants}
                onChange={setVariants}
                queryKey={['stocktake-variants', client.environmentId]}
                search={variantSearch(client)}
              />
            </div>
          </div>
        ) : null}
        <div className="flex flex-col gap-1 sm:w-1/2">
          <label htmlFor={`${id}-since`}>{t(m.form.since)}</label>
          <DatePicker id={`${id}-since`} value={since} onChange={setSince} />
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor={`${id}-note`}>{t(m.form.note)}</label>
          <Textarea
            id={`${id}-note`}
            rows={2}
            maxLength={2000}
            value={note}
            onChange={(event) => {
              setNote(event.target.value);
            }}
          />
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        ) : null}
      </div>
    </Dialog>
  );
}
