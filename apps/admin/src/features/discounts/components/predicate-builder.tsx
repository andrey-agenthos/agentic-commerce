import { callOperation } from '@commerce/api-client';
import { promotionValidatePredicate } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker, useDebounced, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Input,
  Select,
  Switch,
  Textarea,
} from '../../../shared/ui';
import { entityNames, entitySearch, type Client } from '../api/search';
import { builderMessages as m } from '../lib/builder-messages';
import {
  appendAt,
  asGroup,
  builderCanShow,
  childrenOf,
  fieldsOf,
  groupOp,
  isNot,
  isRecord,
  leafCount,
  newLeaf,
  replaceAt,
  simplify,
  toggleGroupOp,
  withOperator,
  type FieldSpec,
  type Json,
  type Node,
  type Path,
  type PredicateKind,
} from '../lib/predicate';

export type ChannelRef = { id: string; name: string; currency: string };

type Props = {
  kind: PredicateKind;
  value: Json;
  onChange: (value: Json) => void;
  /** Names the builder region. */
  label: string;
  /** Shown while the predicate is empty. */
  emptyLabel: string;
  client: Client;
  channels: readonly ChannelRef[];
  readOnly?: boolean;
};

const MAX_DEPTH = 6;
const fieldLabel = (field: string) =>
  (m.predicate.fields as Record<string, typeof m.predicate.yes>)[field] ?? null;
const opLabel = (op: string) =>
  (m.predicate.operators as Record<string, typeof m.predicate.yes>)[op] ?? null;

/**
 * The condition builder of F13 §12.2 section B: rows of field, operator and value grouped by
 * "All of these" / "Any of these", nested groups, "Exclude…" (NOT), an "Edit as JSON" mode for
 * fields without a visual editor, and live validation through `promotion.validate_predicate`.
 */
export function PredicateBuilder({
  kind,
  value,
  onChange,
  label,
  emptyLabel,
  client,
  channels,
  readOnly = false,
}: Props) {
  const t = useT();
  const showable = builderCanShow(kind, value);
  const [jsonMode, setJsonMode] = useState(!showable);
  const [jsonText, setJsonText] = useState(() => JSON.stringify(value ?? null, null, 2));
  const [jsonError, setJsonError] = useState(false);
  const currencies = [...new Set(channels.map((channel) => channel.currency))];
  const root = asGroup(value ?? null);

  const simplified = simplify(value ?? null);
  const serialized = JSON.stringify(simplified);
  const debounced = useDebounced(serialized, 500);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const validation = useQuery({
    queryKey: [
      'promotion-validate-predicate',
      client.environmentId,
      kind,
      debounced,
      channels.map((c) => c.id),
    ],
    queryFn: () =>
      callOperation(client, promotionValidatePredicate, {
        predicate: JSON.parse(debounced) as Node,
        kind,
        channel_ids: channels.map((channel) => channel.id),
      }),
    enabled: debounced !== 'null' && !readOnly,
  });

  const change = (next: Json) => {
    onChange(next);
  };

  return (
    <div
      role="group"
      aria-label={label}
      className="border-border flex flex-col gap-2 rounded-md border p-3"
    >
      <div className="flex items-center gap-2 text-sm">
        <span className="font-medium">{label}</span>
        <span className="text-muted-fg num">
          {t(m.predicate.conditions, { count: leafCount(value ?? null) })}
        </span>
        <label className="ml-auto flex items-center gap-2 text-xs">
          <Switch
            checked={jsonMode}
            disabled={readOnly || !showable}
            aria-label={t(m.predicate.json)}
            onCheckedChange={(checked) => {
              setJsonMode(checked);
              setJsonText(JSON.stringify(simplify(value ?? null), null, 2));
              setJsonError(false);
            }}
          />
          {t(m.predicate.json)}
        </label>
      </div>
      {!showable ? <p className="text-muted-fg text-xs">{t(m.predicate.jsonOnly)}</p> : null}
      {jsonMode ? (
        <>
          <Textarea
            aria-label={t(m.predicate.jsonLabel)}
            className="num min-h-32"
            value={jsonText}
            readOnly={readOnly}
            onChange={(event) => {
              setJsonText(event.target.value);
              try {
                const parsed = JSON.parse(
                  event.target.value === '' ? 'null' : event.target.value,
                ) as Json;
                setJsonError(false);
                change(parsed);
              } catch {
                setJsonError(true);
              }
            }}
          />
          {jsonError ? (
            <p role="alert" className="text-bad-fg text-xs">
              {t(m.predicate.jsonInvalid)}
            </p>
          ) : null}
        </>
      ) : root === null ? (
        <>
          <p className="text-muted-fg text-sm">{emptyLabel}</p>
          {readOnly ? null : (
            <AddButtons
              kind={kind}
              depth={1}
              onAdd={(child) => {
                change(appendAt(null, [], child));
              }}
              currencies={currencies}
            />
          )}
        </>
      ) : (
        <GroupView
          kind={kind}
          root={root}
          path={[]}
          depth={1}
          onChange={change}
          client={client}
          channels={channels}
          currencies={currencies}
          readOnly={readOnly}
        />
      )}
      {validation.data && !validation.data.valid ? (
        <ul role="alert" className="text-bad-fg text-xs">
          {validation.data.errors.map((error) => (
            <li key={`${error.path}:${error.reason}`} className="num">
              {t(m.predicate.error, { path: error.path || '·', reason: error.reason })}
            </li>
          ))}
        </ul>
      ) : null}
      {validation.data?.warnings.map((warning) => (
        <p key={`${warning.path}:${warning.channel_id}`} className="text-warn-fg text-xs">
          {t(m.predicate.currencyMissing, {
            channel:
              channels.find((channel) => channel.id === warning.channel_id)?.name ??
              warning.channel_id,
          })}
        </p>
      ))}
    </div>
  );
}

type GroupProps = {
  kind: PredicateKind;
  root: Json;
  path: Path;
  depth: number;
  onChange: (value: Json) => void;
  client: Client;
  channels: readonly ChannelRef[];
  currencies: readonly string[];
  readOnly: boolean;
};
const REMOVE_GLYPH = '×';

function nodeAtPath(root: Json, path: Path): Json {
  let node = root;
  for (const step of path)
    node = step === -1 ? (isNot(node) ? node.not : null) : childrenOf(node)[step];
  return node;
}

function GroupView(props: GroupProps) {
  const t = useT();
  const { kind, root, path, depth, onChange, readOnly, currencies } = props;
  const node = nodeAtPath(root, path);
  const op = groupOp(node) ?? 'and';
  const children = childrenOf(node);
  const set = (next: Json) => {
    onChange(next);
  };
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center gap-2 text-sm">
        <Select
          aria-label={t(m.predicate.joiner)}
          value={op}
          disabled={readOnly}
          className="w-44"
          onValueChange={(next) => {
            if (next !== op) set(toggleGroupOp(root, path));
          }}
          options={[
            { value: 'and', label: t(m.predicate.all) },
            { value: 'or', label: t(m.predicate.any) },
          ]}
        />
        {path.length > 0 && !readOnly ? (
          <Button
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => {
              set(replaceAt(root, path, null));
            }}
          >
            {t(m.predicate.removeGroup)}
          </Button>
        ) : null}
      </div>
      <ul className="flex flex-col gap-2 pl-3">
        {children.map((child, index) => {
          const childPath = [...path, index];
          // Conditions have no id; the position is the identity of a row in the tree.
          const head = isRecord(child) ? asText(child.field) || (Object.keys(child)[0] ?? '') : '';
          const key = `${String(index)}:${head}`;
          if (groupOp(child)) {
            return (
              <li key={key} className="border-border rounded-md border p-2">
                <GroupView {...props} path={childPath} depth={depth + 1} />
              </li>
            );
          }
          if (isNot(child)) {
            const innerPath = [...childPath, -1];
            return (
              <li key={key} className="border-border rounded-md border border-dashed p-2">
                <p className="text-muted-fg mb-1 text-xs font-medium">{t(m.predicate.not)}</p>
                {groupOp(child.not) ? (
                  <GroupView {...props} path={innerPath} depth={depth + 2} />
                ) : (
                  <LeafRow {...props} path={innerPath} leaf={child.not as Node} />
                )}
              </li>
            );
          }
          return (
            <li key={key}>
              <LeafRow {...props} path={childPath} leaf={child as Node} />
            </li>
          );
        })}
      </ul>
      {readOnly ? null : (
        <AddButtons
          kind={kind}
          depth={depth}
          currencies={currencies}
          onAdd={(child) => {
            set(appendAt(root, path, child));
          }}
        />
      )}
    </div>
  );
}

function AddButtons({
  kind,
  depth,
  currencies,
  onAdd,
}: {
  kind: PredicateKind;
  depth: number;
  currencies: readonly string[];
  onAdd: (child: Json) => void;
}) {
  const t = useT();
  const fields = Object.keys(fieldsOf(kind));
  const first = fields[0] ?? 'product';
  return (
    <div className="flex flex-wrap gap-2">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm">{t(m.predicate.addCondition)}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent>
          {fields.map((field) => {
            const name = fieldLabel(field);
            return (
              <DropdownMenuItem
                key={field}
                onSelect={() => {
                  onAdd(newLeaf(kind, field, currencies));
                }}
              >
                {name ? t(name) : field}
              </DropdownMenuItem>
            );
          })}
        </DropdownMenuContent>
      </DropdownMenu>
      {depth < MAX_DEPTH - 1 ? (
        <>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onAdd({ or: [newLeaf(kind, first, currencies)] });
            }}
          >
            {t(m.predicate.addGroup)}
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              onAdd({ not: { and: [newLeaf(kind, first, currencies)] } });
            }}
          >
            {t(m.predicate.addExclusion)}
          </Button>
        </>
      ) : null}
    </div>
  );
}

function LeafRow({
  kind,
  root,
  path,
  leaf,
  onChange,
  client,
  channels,
  currencies,
  readOnly,
}: GroupProps & { leaf: Node }) {
  const t = useT();
  const fields = fieldsOf(kind);
  const field = String(leaf.field);
  const spec = fields[field];
  const set = (next: Node | null) => {
    onChange(replaceAt(root, path, next));
  };
  if (!spec) return null;
  const op = String(leaf.op);
  return (
    <div className="flex flex-wrap items-start gap-2">
      <Select
        aria-label={t(m.predicate.field)}
        className="w-44"
        value={field}
        disabled={readOnly}
        onValueChange={(next) => {
          set(newLeaf(kind, next, currencies));
        }}
        options={Object.keys(fields).map((key) => {
          const name = fieldLabel(key);
          return { value: key, label: name ? t(name) : key };
        })}
      />
      <Select
        aria-label={t(m.predicate.operator)}
        className="w-48"
        value={op}
        disabled={readOnly || spec.ops.length === 1}
        onValueChange={(next) => {
          set(withOperator(kind, leaf, next, currencies));
        }}
        options={spec.ops.map((key) => {
          const name = opLabel(key);
          return { value: key, label: name ? t(name) : key };
        })}
      />
      <div className="min-w-56 flex-1">
        <ValueEditor
          key={`${field}:${op}`}
          spec={spec}
          op={op}
          value={leaf.value}
          onChange={(value) => {
            set({ ...leaf, value });
          }}
          client={client}
          channels={channels}
          readOnly={readOnly}
        />
      </div>
      {readOnly ? null : (
        <Button
          size="sm"
          variant="ghost"
          aria-label={t(m.predicate.remove)}
          onClick={() => {
            set(null);
          }}
        >
          {REMOVE_GLYPH}
        </Button>
      )}
    </div>
  );
}

const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asText = (value: unknown) =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';

function ValueEditor({
  spec,
  op,
  value,
  onChange,
  client,
  channels,
  readOnly,
}: {
  spec: FieldSpec;
  op: string;
  value: unknown;
  onChange: (value: unknown) => void;
  client: Client;
  channels: readonly ChannelRef[];
  readOnly: boolean;
}) {
  const t = useT();
  const ids = asArray(value).map(String);
  const [picked, setPicked] = useState<PickerOption[]>(() => ids.map((id) => ({ id, label: id })));
  // Saved conditions hold ids only: their names are looked up.
  const unnamed = picked.flatMap((option) => (option.label === option.id ? [option.id] : []));
  const entity = spec.entity ?? 'product';
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const names = useQuery({
    queryKey: ['promotion-predicate-entity', client.environmentId, entity, 'names', unnamed],
    queryFn: ({ signal }) => entityNames(client, entity, unnamed, signal),
    enabled: spec.value === 'ids' && unnamed.length > 0,
    staleTime: 60_000,
  });
  const shown = picked.map(
    (option) => names.data?.find((found) => found.id === option.id) ?? option,
  );
  const ranged = op === 'between';

  switch (spec.value) {
    case 'ids':
      return (
        <EntityPicker
          label={t(m.predicate.value)}
          multiple
          disabled={readOnly}
          value={shown}
          queryKey={['promotion-predicate-entity', client.environmentId, entity]}
          search={entitySearch(client, entity)}
          onChange={(next) => {
            setPicked(next);
            onChange(next.map((option) => option.id));
          }}
        />
      );
    case 'enum': {
      const labels: Record<string, typeof m.predicate.yes> = {
        ...m.predicate.kinds,
        ...m.predicate.weekdays,
        ...m.predicate.surfaces,
      };
      return (
        <div className="flex flex-wrap gap-3" role="group" aria-label={t(m.predicate.value)}>
          {(spec.values ?? []).map((option) => {
            const name = labels[option];
            return (
              <label key={option} className="flex items-center gap-1.5 text-sm">
                <Checkbox
                  checked={ids.includes(option)}
                  disabled={readOnly}
                  onCheckedChange={(checked) => {
                    onChange(checked ? [...ids, option] : ids.filter((id) => id !== option));
                  }}
                />
                {name ? t(name) : option}
              </label>
            );
          })}
        </div>
      );
    }
    case 'channels':
      return (
        <div className="flex flex-wrap gap-3" role="group" aria-label={t(m.predicate.value)}>
          {channels.map((channel) => (
            <label key={channel.id} className="flex items-center gap-1.5 text-sm">
              <Checkbox
                checked={ids.includes(channel.id)}
                disabled={readOnly}
                onCheckedChange={(checked) => {
                  onChange(checked ? [...ids, channel.id] : ids.filter((id) => id !== channel.id));
                }}
              />
              {channel.name}
            </label>
          ))}
        </div>
      );
    case 'strings':
      return (
        <Input
          aria-label={t(m.predicate.commaSeparated)}
          disabled={readOnly}
          value={op === 'starts_with' ? asText(value) : ids.join(', ')}
          onChange={(event) => {
            const text = event.target.value;
            onChange(
              op === 'starts_with'
                ? text
                : text
                    .split(',')
                    .map((item) => item.trim())
                    .filter((item) => item !== ''),
            );
          }}
        />
      );
    case 'boolean':
      return (
        <label className="flex h-8 items-center gap-2 text-sm">
          <Switch
            checked={value === true}
            disabled={readOnly}
            aria-label={t(m.predicate.value)}
            onCheckedChange={(checked) => {
              onChange(checked);
            }}
          />
          {t(m.predicate.yes)}
        </label>
      );
    case 'integer': {
      const parts = ranged ? asArray(value) : [value];
      const setPart = (index: number, text: string) => {
        const parsed = Number.parseInt(text, 10);
        const next = Number.isNaN(parsed) ? 0 : parsed;
        if (!ranged) onChange(next);
        else onChange(parts.map((part, i) => (i === index ? next : part)));
      };
      return (
        <div className="flex gap-2">
          {parts.map((part, index) => (
            <Input
              // eslint-disable-next-line react/no-array-index-key -- FE-21: from/to inputs are positional
              key={index}
              className="num w-28"
              inputMode="numeric"
              disabled={readOnly}
              aria-label={t(
                ranged ? (index === 0 ? m.predicate.from : m.predicate.to) : m.predicate.value,
              )}
              value={asText(part)}
              onChange={(event) => {
                setPart(index, event.target.value);
              }}
            />
          ))}
        </div>
      );
    }
    case 'time_range': {
      const parts = asArray(value).map(asText);
      return (
        <div className="flex gap-2">
          {[0, 1].map((index) => (
            <Input
              key={index}
              className="num w-24"
              placeholder="17:00"
              disabled={readOnly}
              aria-label={t(index === 0 ? m.predicate.from : m.predicate.to)}
              value={parts[index] ?? ''}
              onChange={(event) => {
                const next = [parts[0] ?? '', parts[1] ?? ''];
                next[index] = event.target.value;
                onChange(next);
              }}
            />
          ))}
        </div>
      );
    }
    case 'money': {
      const byCurrency = isRecord(value) && isRecord(value.by_currency) ? value.by_currency : {};
      const currencies = [
        ...new Set([...channels.map((c) => c.currency), ...Object.keys(byCurrency)]),
      ];
      const setAmount = (currency: string, index: number, text: string) => {
        const current = byCurrency[currency];
        const next = ranged
          ? [0, 1].map((i) => (i === index ? text : asText(asArray(current)[i])))
          : text;
        const entries = { ...byCurrency, [currency]: next };
        onChange({
          by_currency: Object.fromEntries(
            Object.entries(entries).filter(([, amount]) =>
              Array.isArray(amount) ? amount.some((part) => part !== '') : amount !== '',
            ),
          ),
        });
      };
      return (
        <div className="flex flex-col gap-1">
          {currencies.map((currency) => {
            const current = byCurrency[currency];
            return (
              <div key={currency} className="flex items-center gap-2">
                <span className="text-muted-fg num w-10 text-xs">{currency}</span>
                {(ranged ? [0, 1] : [0]).map((index) => (
                  <Input
                    key={index}
                    className="num w-28"
                    inputMode="decimal"
                    disabled={readOnly}
                    aria-label={`${t(ranged ? (index === 0 ? m.predicate.from : m.predicate.to) : m.predicate.value)} ${currency}`}
                    value={ranged ? asText(asArray(current)[index]) : asText(current)}
                    onChange={(event) => {
                      setAmount(currency, index, event.target.value.replace(',', '.'));
                    }}
                  />
                ))}
              </div>
            );
          })}
        </div>
      );
    }
  }
}
