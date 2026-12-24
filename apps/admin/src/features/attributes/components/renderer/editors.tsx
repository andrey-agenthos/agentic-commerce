import type { ApiClientOptions } from '@commerce/api-client';
import { callOperation } from '@commerce/api-client';
import {
  brandList,
  categoryList,
  collectionList,
  productList,
  variantList,
  type Asset,
  type Attribute,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { AtSign, Link2 } from 'lucide-react';
import { useState } from 'react';
import {
  AssetPicker,
  DateTimeInput,
  EntityPicker,
  RichTextEditor,
  useDebounced,
  type PickerOption,
} from '../../../../shared/inputs';
import { useFormat, useT } from '../../../../shared/i18n';
import {
  Button,
  Checkbox,
  Combobox,
  Input,
  Select,
  StatusBadge,
  Textarea,
  Tooltip,
  cn,
} from '../../../../shared/ui';
import { choiceOptionsQuery } from '../../api/queries';
import { rendererMessages as m } from '../../lib/renderer/messages';
import { plaintextLength } from '../../lib/renderer/rich-text-blocks';
import { convertUnit, convertibleUnits } from '../../lib/renderer/units';
import { ManageValuesDialog } from '../manage-values-dialog';
import type { AttributeDraft, ChoiceRef, FileRef, RefTarget } from '../../lib/renderer/value';

/** What every editor needs besides its own value. */
export type EditorContext = {
  /** The API client of the environment (`environmentId` set). */
  client: ApiClientOptions & { environmentId: string };
  timeZone: string;
  /** May the user create a value of this attribute inline (F06 §8.1.1, AC-F06-55)? */
  canCreateValues: (attribute: Attribute) => boolean;
  /** "Manage values" in a dialog, for a user with `attributes:write`. */
  manageValues?: { canDelete: boolean } | undefined;
};

export type EditorProps<D extends AttributeDraft = AttributeDraft> = {
  attribute: Attribute;
  draft: D;
  onChange: (draft: AttributeDraft) => void;
  onBlur: () => void;
  id: string;
  label: string;
  invalid: boolean;
  describedBy?: string | undefined;
  /** Datagrid popover: swatches as a dropdown, no counters. */
  compact?: boolean;
  /** A variant option: the value can't be cleared. */
  isOption?: boolean;
  context: EditorContext;
};

const num = (value: unknown): number | undefined =>
  typeof value === 'number'
    ? value
    : typeof value === 'string' && value !== '' && Number.isFinite(Number(value))
      ? Number(value)
      : undefined;

function SwatchChip({ hex, className }: { hex: string | null | undefined; className?: string }) {
  return (
    <span
      aria-hidden="true"
      className={cn('border-border inline-block size-4 shrink-0 rounded-full border', className)}
      // A swatch is the value's own colour, not a design token (F06 §5.13.3).
      style={hex ? { backgroundColor: hex } : undefined}
    />
  );
}

function useChoiceOptions(context: EditorContext, attribute: Attribute, search: string) {
  // More than 100 values: search on the server after 300 ms (§12.4.2); else filter locally.
  const remote = attribute.value_count > 100;
  const query = useDebounced(remote ? search : '', 300);
  const result = useQuery(
    choiceOptionsQuery(context.client, context.client.environmentId, attribute.id, query),
  );
  const values = result.data?.items ?? [];
  return { remote, values, loading: result.isPending };
}

function ChoiceEditor({
  attribute,
  draft,
  onChange,
  onBlur,
  id,
  label,
  invalid,
  compact = false,
  isOption = false,
  context,
}: EditorProps<Extract<AttributeDraft, { kind: 'choice' }>>) {
  const t = useT();
  const [search, setSearch] = useState('');
  const { remote, values, loading } = useChoiceOptions(context, attribute, search);
  const multiple = attribute.input_type === 'multiselect';
  const max = num(attribute.input_config['max_values']);
  const createAllowed =
    attribute.input_type !== 'swatch' &&
    attribute.input_config['allow_inline_values'] !== false &&
    context.canCreateValues(attribute);
  const known = new Map<string, ChoiceRef>(
    values.map((value) => [
      value.id,
      { id: value.id, name: value.name, hex: value.swatch?.hex ?? null },
    ]),
  );
  for (const value of draft.values) if (value.id !== null) known.set(value.id, value);
  const keyOf = (value: ChoiceRef) => value.id ?? `new:${value.name}`;
  const options = values.map((value) => ({
    value: value.id,
    label: value.name,
    hint: value.external_reference ?? undefined,
    leading: attribute.input_type === 'swatch' ? <SwatchChip hex={value.swatch?.hex} /> : null,
  }));
  const chips = multiple ? (
    <ul className="flex flex-wrap gap-1" aria-label={label}>
      {draft.values.map((value) => (
        <li
          key={keyOf(value)}
          className="bg-subtle border-border flex items-center gap-1 rounded-md border px-2 py-0.5 text-xs"
        >
          {value.name}
          {value.id === null ? <StatusBadge tone="info">{t(m.newChip)}</StatusBadge> : null}
          {value.archived ? <StatusBadge tone="neutral">{t(m.archivedChip)}</StatusBadge> : null}
          <Button
            variant="ghost"
            size="sm"
            className="h-5 px-1"
            aria-label={t(m.remove, { name: value.name })}
            onClick={() => {
              onChange({ kind: 'choice', values: draft.values.filter((item) => item !== value) });
            }}
          >
            {t(m.removeGlyph)}
          </Button>
        </li>
      ))}
    </ul>
  ) : null;
  const single = multiple ? undefined : draft.values[0];
  return (
    <div className="flex flex-col gap-1">
      <Combobox
        id={id}
        label={label}
        options={options}
        value={draft.values.map(keyOf)}
        multiple={multiple}
        invalid={invalid}
        onBlur={onBlur}
        emptyLabel={t(loading ? m.loading : m.noOptions)}
        labelOf={(value) =>
          known.get(value)?.name ??
          draft.values.find((item) => keyOf(item) === value)?.name ??
          value
        }
        chips={chips}
        {...(remote ? { onQueryChange: setSearch } : {})}
        {...(createAllowed
          ? {
              createLabel: (text: string) => t(m.create, { text }),
              onCreate: (text: string) => {
                const created: ChoiceRef = { id: null, name: text };
                onChange({
                  kind: 'choice',
                  values: multiple ? [...draft.values, created] : [created],
                });
              },
            }
          : {})}
        onChange={(keys) => {
          onChange({
            kind: 'choice',
            values: keys.flatMap((key) => {
              const found = known.get(key) ?? draft.values.find((item) => keyOf(item) === key);
              return found ? [found] : [];
            }),
          });
        }}
        trailing={
          <>
            {single && !isOption && !compact ? (
              <Button
                variant="ghost"
                size="icon"
                aria-label={t(m.clear, { name: attribute.name })}
                onClick={() => {
                  onChange({ kind: 'choice', values: [] });
                }}
              >
                {t(m.removeGlyph)}
              </Button>
            ) : null}
            {multiple && max !== undefined && max < 100 && !compact ? (
              <span className="text-muted-fg num text-xs">
                {t(m.counter, { count: draft.values.length, max })}
              </span>
            ) : null}
          </>
        }
      />
      {single?.archived ? (
        <span>
          <StatusBadge tone="neutral">{t(m.archivedChip)}</StatusBadge>
        </span>
      ) : null}
      {single?.id === null ? (
        <span>
          <StatusBadge tone="info">{t(m.newChip)}</StatusBadge>
        </span>
      ) : null}
    </div>
  );
}

function SwatchGrid(props: EditorProps<Extract<AttributeDraft, { kind: 'choice' }>>) {
  const { attribute, draft, onChange, onBlur, label, context } = props;
  const t = useT();
  const [search, setSearch] = useState('');
  const { values } = useChoiceOptions(context, attribute, search);
  const lower = search.trim().toLowerCase();
  const shown = values.filter((value) => lower === '' || value.name.toLowerCase().includes(lower));
  const [managing, setManaging] = useState(false);
  const selected = draft.values[0]?.id ?? null;
  // "Manage values" may have renamed the chosen value since it was picked.
  const selectedName = values.find((value) => value.id === selected)?.name ?? draft.values[0]?.name;
  return (
    <div className="flex flex-col gap-2">
      {attribute.value_count > 24 ? (
        <Input
          aria-label={t(m.searchValues, { name: attribute.name })}
          value={search}
          onChange={(event) => {
            setSearch(event.target.value);
          }}
        />
      ) : null}
      <div role="radiogroup" aria-label={label} className="flex flex-wrap gap-2" onBlur={onBlur}>
        {shown.map((value) => (
          <Tooltip key={value.id} content={value.name}>
            <Button
              variant="ghost"
              size="icon"
              role="radio"
              aria-checked={selected === value.id}
              aria-label={value.name}
              className={cn('size-7 rounded-full p-0', selected === value.id && 'glow-selected')}
              onClick={() => {
                onChange({
                  kind: 'choice',
                  values: [{ id: value.id, name: value.name, hex: value.swatch?.hex ?? null }],
                });
              }}
            >
              <SwatchChip hex={value.swatch?.hex} className="size-6" />
            </Button>
          </Tooltip>
        ))}
      </div>
      {draft.values[0] ? (
        <p className="text-muted-fg flex items-center gap-2 text-xs">
          {selectedName}
          {draft.values[0].archived ? (
            <StatusBadge tone="neutral">{t(m.archivedChip)}</StatusBadge>
          ) : null}
        </p>
      ) : null}
      {context.manageValues ? (
        <Button
          variant="ghost"
          size="sm"
          className="self-start px-1.5 text-xs underline"
          aria-label={t(m.manageValuesOf, { name: attribute.name })}
          onClick={() => {
            setManaging(true);
          }}
        >
          {t(m.manageValues)}
        </Button>
      ) : null}
      {managing && context.manageValues ? (
        <ManageValuesDialog
          client={context.client}
          attribute={attribute}
          canDelete={context.manageValues.canDelete}
          onClose={() => {
            setManaging(false);
          }}
        />
      ) : null}
    </div>
  );
}

function BooleanEditor({
  attribute,
  draft,
  onChange,
  onBlur,
  id,
  label,
  context,
}: EditorProps<Extract<AttributeDraft, { kind: 'boolean' }>>) {
  const t = useT();
  // The two system values carry the labels ("Organic / Not organic", §5.13.4).
  const { values } = useChoiceOptions(context, attribute, '');
  const yes = values.find((value) => value.slug === 'true')?.name ?? t(m.yes);
  const no = values.find((value) => value.slug === 'false')?.name ?? t(m.no);
  if (attribute.input_config['false_means_unset'] === true) {
    return (
      <div className="flex items-center gap-2">
        <Checkbox
          id={id}
          checked={draft.value === true}
          onBlur={onBlur}
          onCheckedChange={(checked) => {
            onChange({ kind: 'boolean', value: checked ? true : null });
          }}
        />
        <label htmlFor={id} className="text-sm">
          {yes}
        </label>
      </div>
    );
  }
  const choices: { value: boolean | null; text: string }[] = [
    { value: true, text: yes },
    { value: false, text: no },
    { value: null, text: t(m.booleanUnset) },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="border-border-strong inline-flex w-fit rounded-md border p-0.5"
      onBlur={onBlur}
    >
      {choices.map((choice) => (
        <Button
          key={String(choice.value)}
          role="radio"
          aria-checked={draft.value === choice.value}
          variant={draft.value === choice.value ? 'primary' : 'ghost'}
          size="sm"
          onClick={() => {
            onChange({ kind: 'boolean', value: choice.value });
          }}
        >
          {choice.text}
        </Button>
      ))}
    </div>
  );
}

function transform(attribute: Attribute, text: string): string {
  const mode = attribute.input_config['transform'];
  if (mode === 'uppercase') return text.toUpperCase();
  if (mode === 'lowercase') return text.toLowerCase();
  return text;
}

function PlainTextEditor({
  attribute,
  draft,
  onChange,
  onBlur,
  id,
  invalid,
  describedBy,
  compact = false,
}: EditorProps<Extract<AttributeDraft, { kind: 'text' }>>) {
  const t = useT();
  const max = num(attribute.input_config['max_length']) ?? 255;
  const multiline = attribute.input_config['multiline'] === true && !compact;
  const length = Array.from(draft.value).length;
  const common = {
    id,
    value: draft.value,
    placeholder: attribute.placeholder ?? undefined,
    'aria-invalid': invalid || undefined,
    'aria-describedby': describedBy,
    onBlur: () => {
      if (attribute.input_config['trim'] !== false && draft.value !== draft.value.trim()) {
        onChange({ kind: 'text', value: draft.value.trim() });
      }
      onBlur();
    },
  };
  return (
    <div className="flex flex-col gap-1">
      {multiline ? (
        <Textarea
          {...common}
          rows={Math.min(10, Math.max(2, draft.value.split('\n').length))}
          onChange={(event) => {
            onChange({ kind: 'text', value: transform(attribute, event.target.value) });
          }}
        />
      ) : (
        <Input
          {...common}
          onChange={(event) => {
            onChange({ kind: 'text', value: transform(attribute, event.target.value) });
          }}
        />
      )}
      {length >= max * 0.8 ? (
        <span className="text-muted-fg num self-end text-xs">
          {t(m.counter, { count: length, max })}
        </span>
      ) : null}
    </div>
  );
}

function RichEditor({
  attribute,
  draft,
  onChange,
  label,
}: EditorProps<Extract<AttributeDraft, { kind: 'rich' }>>) {
  const t = useT();
  const max = num(attribute.input_config['max_length']) ?? 10_000;
  return (
    <div className="flex flex-col gap-1">
      <RichTextEditor
        label={label}
        value={draft.value}
        onChange={(value) => {
          onChange({ kind: 'rich', value });
        }}
      />
      <span className="text-muted-fg num self-end text-xs">
        {t(m.counter, { count: plaintextLength(draft.value), max })}
      </span>
    </div>
  );
}

function NumericEditor({
  attribute,
  draft,
  onChange,
  onBlur,
  id,
  invalid,
  describedBy,
}: EditorProps<Extract<AttributeDraft, { kind: 'numeric' }>>) {
  const t = useT();
  const [converted, setConverted] = useState<string | null>(null);
  const config = attribute.input_config;
  const units = convertibleUnits(attribute.unit_system, attribute.unit);
  const unitText = attribute.unit_label ?? attribute.unit ?? '';
  const places = config['integer_only'] === true ? 0 : (num(config['decimal_places']) ?? 2);
  const min = num(config['min']);
  const max = num(config['max']);
  const placeholder =
    attribute.placeholder ??
    (min !== undefined && max !== undefined
      ? t(m.rangePlaceholder, { min, max, unit: unitText })
      : undefined);
  const step = num(config['step']) ?? 10 ** -places;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex items-center gap-1">
        <Input
          id={id}
          inputMode="decimal"
          step={step}
          className="num"
          value={draft.value}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy}
          onChange={(event) => {
            setConverted(null);
            onChange({ ...draft, value: event.target.value });
          }}
          onBlur={() => {
            // Locales with a decimal comma: normalised to "." (§12.4.2).
            const text = draft.value.trim().replace(',', '.');
            const value = Number(text);
            if (
              text !== '' &&
              Number.isFinite(value) &&
              draft.unit !== null &&
              attribute.unit !== null &&
              draft.unit !== attribute.unit
            ) {
              const result = convertUnit(
                value,
                draft.unit,
                attribute.unit,
                attribute.unit_system,
                places,
              );
              if (result !== null) {
                setConverted(result);
                onChange({ kind: 'numeric', value: result, unit: attribute.unit });
              }
            } else if (text !== draft.value) {
              onChange({ ...draft, value: text });
            }
            onBlur();
          }}
        />
        {units.length > 1 ? (
          <Select
            aria-label={t(m.unitLabel, { name: attribute.name })}
            className="w-24"
            value={draft.unit ?? attribute.unit ?? ''}
            options={units.map((unit) => ({ value: unit, label: unit }))}
            onValueChange={(unit) => {
              setConverted(null);
              onChange({ ...draft, unit });
            }}
          />
        ) : unitText === '' ? null : (
          <span className="text-muted-fg text-sm">{unitText}</span>
        )}
      </div>
      {converted === null ? null : (
        <p className="text-muted-fg text-xs" role="status">
          {t(m.converted, { value: converted, unit: attribute.unit ?? '' })}
        </p>
      )}
    </div>
  );
}

function FileEditor({
  attribute,
  draft,
  onChange,
  label,
  context,
}: EditorProps<Extract<AttributeDraft, { kind: 'file' }>>) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const types = Array.isArray(attribute.input_config['allowed_mime_types'])
    ? (attribute.input_config['allowed_mime_types'] as string[])
    : [];
  const maxBytes = num(attribute.input_config['max_file_size_bytes']) ?? 20_971_520;
  const [problem, setProblem] = useState<string | null>(null);
  const accept = (asset: Asset): string | null => {
    const mime = asset.mime_type ?? '';
    const allowed =
      types.length === 0 ||
      types.some(
        (type) =>
          type === '*/*' ||
          type === mime ||
          (type.endsWith('/*') && mime.startsWith(type.slice(0, -1))),
      );
    if (!allowed) return t(m.errors.fileType, { list: types.join(', ') });
    if ((asset.bytes ?? 0) > maxBytes) {
      return t(m.errors.fileSize, { size: format.number(maxBytes / 1_048_576) });
    }
    return null;
  };
  const file: FileRef | null = draft.value;
  return (
    <div className="flex flex-col gap-2">
      {file ? (
        <div className="border-border flex items-center gap-3 rounded-md border p-2 text-sm">
          <span className="flex-1 truncate">{file.name}</span>
          {file.size === undefined ? null : (
            <span className="text-muted-fg num text-xs">{format.number(file.size)}</span>
          )}
          <Button
            size="sm"
            onClick={() => {
              setOpen(true);
            }}
          >
            {t(m.replaceFile)}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onChange({ kind: 'file', value: null });
            }}
          >
            {t(m.removeFile)}
          </Button>
        </div>
      ) : (
        <div className="border-border flex flex-col items-start gap-1 rounded-md border border-dashed p-3">
          <Button
            size="sm"
            aria-label={`${label}: ${t(m.chooseFile)}`}
            onClick={() => {
              setOpen(true);
            }}
          >
            {t(m.chooseFile)}
          </Button>
          <span className="text-muted-fg text-xs">
            {t(m.fileHint, {
              types: types.length === 0 ? '*/*' : types.join(', '),
              size: format.number(maxBytes / 1_048_576),
            })}
          </span>
        </div>
      )}
      {problem ? (
        <p role="alert" className="text-bad-fg text-xs">
          {problem}
        </p>
      ) : null}
      <AssetPicker
        api={context.client}
        open={open}
        onOpenChange={setOpen}
        {...(types.length === 0 ? {} : { acceptMime: types })}
        onConfirm={(assets) => {
          const asset = assets[0];
          if (!asset) return;
          const reason = accept(asset);
          setProblem(reason);
          if (reason !== null) return;
          onChange({
            kind: 'file',
            value: {
              id: asset.id,
              name: asset.original_filename ?? asset.name,
              ...(asset.bytes === null ? {} : { size: asset.bytes }),
              ...(asset.mime_type ? { contentType: asset.mime_type } : {}),
            },
          });
        }}
      />
    </div>
  );
}

type Search = (query: string, signal: AbortSignal) => Promise<PickerOption[]>;

/** The list operation that finds targets of a reference attribute (§12.4.2 entity picker). */
export function referenceSearch(context: EditorContext, attribute: Attribute): Search {
  const client = context.client;
  const restrict = attribute.reference_type_ids;
  switch (attribute.entity_type) {
    case 'product':
      return async (search) => {
        const page = await callOperation(client, productList, {
          first: 20,
          search,
          ...(restrict.length > 0 ? { filter: { product_type: { in: restrict } } } : {}),
        });
        return page.items.map((item) => ({ id: item.id, label: item.name }));
      };
    case 'product_variant':
      return async (search) => {
        const page = await callOperation(client, variantList, { first: 20, search });
        return page.items.map((item) => ({
          id: item.id,
          label: item.display_name,
          secondary: item.sku ?? undefined,
        }));
      };
    case 'category':
      return async (search) => {
        const page = await callOperation(client, categoryList, { first: 20, search });
        return page.items.map((item) => ({ id: item.id, label: item.name }));
      };
    case 'collection':
      return async (search) => {
        const page = await callOperation(client, collectionList, { first: 20, search });
        return page.items.map((item) => ({ id: item.id, label: item.name }));
      };
    case 'brand':
      return async (search) => {
        const page = await callOperation(client, brandList, { first: 20, search });
        return page.items.map((item) => ({ id: item.id, label: item.name }));
      };
    case 'page':
    case null:
      // F21 pages are not built: nothing to pick yet.
      return () => Promise.resolve([]);
  }
}

function ReferenceEditor({
  attribute,
  draft,
  onChange,
  label,
  invalid,
  context,
}: EditorProps<Extract<AttributeDraft, { kind: 'reference' }>>) {
  return (
    <EntityPicker
      label={label}
      multiple={attribute.input_type === 'multi_reference'}
      invalid={invalid}
      value={draft.values}
      queryKey={['attribute-reference', attribute.id]}
      search={referenceSearch(context, attribute)}
      onChange={(values) => {
        onChange({
          kind: 'reference',
          values: values.map((value): RefTarget => ({
            id: value.id,
            label: value.label,
            ...(value.secondary === undefined ? {} : { secondary: value.secondary }),
          })),
        });
      }}
    />
  );
}

function UrlEditor({
  draft,
  onChange,
  onBlur,
  id,
  invalid,
  describedBy,
  attribute,
}: EditorProps<Extract<AttributeDraft, { kind: 'text' }>>) {
  const t = useT();
  const value = draft.value.trim();
  return (
    <div className="flex items-center gap-1">
      <Link2 aria-hidden="true" className="text-muted-fg size-4 shrink-0" />
      <Input
        id={id}
        value={draft.value}
        placeholder={attribute.placeholder ?? undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange({ kind: 'text', value: event.target.value });
        }}
        onBlur={() => {
          // Auto-prefixes https:// when the scheme is missing (§12.4.2).
          if (value !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(value)) {
            onChange({ kind: 'text', value: `https://${value}` });
          }
          onBlur();
        }}
      />
      {/^https?:\/\//.test(value) ? (
        <Button asChild size="sm">
          <a href={value} target="_blank" rel="noreferrer">
            {t(m.openLink)}
          </a>
        </Button>
      ) : null}
    </div>
  );
}

function EmailEditor({
  draft,
  onChange,
  onBlur,
  id,
  invalid,
  describedBy,
  attribute,
}: EditorProps<Extract<AttributeDraft, { kind: 'text' }>>) {
  return (
    <div className="flex items-center gap-1">
      <AtSign aria-hidden="true" className="text-muted-fg size-4 shrink-0" />
      <Input
        id={id}
        type="email"
        value={draft.value}
        placeholder={attribute.placeholder ?? undefined}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        onChange={(event) => {
          onChange({ kind: 'text', value: event.target.value });
        }}
        onBlur={() => {
          // Lower-cases the domain (§12.4.2).
          const [local, domain] = draft.value.trim().split('@');
          if (local !== undefined && domain !== undefined) {
            onChange({ kind: 'text', value: `${local}@${domain.toLowerCase()}` });
          }
          onBlur();
        }}
      />
    </div>
  );
}

/** The editor of one attribute, by input type (§12.4.2). */
export function AttributeEditor(props: EditorProps) {
  const { attribute, draft } = props;
  switch (draft.kind) {
    case 'choice':
      return attribute.input_type === 'swatch' && props.compact !== true ? (
        <SwatchGrid {...props} draft={draft} />
      ) : (
        <ChoiceEditor {...props} draft={draft} />
      );
    case 'boolean':
      return <BooleanEditor {...props} draft={draft} />;
    case 'rich':
      return <RichEditor {...props} draft={draft} />;
    case 'numeric':
      return <NumericEditor {...props} draft={draft} />;
    case 'file':
      return <FileEditor {...props} draft={draft} />;
    case 'reference':
      return <ReferenceEditor {...props} draft={draft} />;
    case 'text':
      if (attribute.input_type === 'url') return <UrlEditor {...props} draft={draft} />;
      if (attribute.input_type === 'email') return <EmailEditor {...props} draft={draft} />;
      if (attribute.input_type === 'date' || attribute.input_type === 'date_time') {
        return (
          <DateTimeInput
            mode={attribute.input_type === 'date' ? 'date' : 'datetime'}
            label={props.label}
            timeZone={props.context.timeZone}
            value={draft.value}
            invalid={props.invalid}
            onChange={(value) => {
              props.onChange({ kind: 'text', value });
              props.onBlur();
            }}
          />
        );
      }
      return <PlainTextEditor {...props} draft={draft} />;
  }
}
