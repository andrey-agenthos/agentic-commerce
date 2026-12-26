import { ChevronDown, ChevronUp, Trash2 } from 'lucide-react';
import { useId, useState } from 'react';
import { blocksFromDoc, docFromBlocks } from '../../attributes';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, RichTextEditor } from '../../../shared/inputs';
import { Button, Input, Select, Switch, Textarea } from '../../../shared/ui';
import { fieldsOf, omit, type FieldSpec, type FieldSpecs, type Values } from '../lib/draft';
import { fieldLabel, labelText, textOf } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';
import { AssetField } from './asset-field';
import { EntityField } from './entity-field';
import { FieldFrame } from './field-frame';
import {
  charCount,
  numberOption,
  problemOf,
  recordOf,
  textValue,
  type FieldEnv,
  type FieldProblems,
} from './field-support';
import { LinkField } from './link-field';
import { ProductField, ProductListField } from './products-field';

const TEXT_MAX = 2000;
const LIST_MAX = 50;

export type ValueFieldProps = {
  /** The path inside the node's fields, as the API names it in problems. */
  path: string;
  label: string;
  spec: FieldSpec;
  value: unknown;
  /** null clears the field. */
  onChange: (value: unknown) => void;
  disabled: boolean;
  problems: FieldProblems;
  env: FieldEnv;
};

/** One generated field of §8.2. */
export function ValueField(props: ValueFieldProps) {
  const { path, label, spec, value, onChange, disabled, problems, env } = props;
  const id = useId();
  const help = textOf(spec['help'], env.language);
  const required = spec['required'] === true;
  const problem = problemOf(problems, path);
  const invalid = problem === undefined ? {} : { 'aria-invalid': true as const };
  const frame = { label, required, help, problem };

  switch (spec.type) {
    case 'text': {
      const text = textValue(value);
      const common = {
        id,
        value: text,
        disabled,
        ...invalid,
        onChange: (event: { target: { value: string } }) => {
          onChange(event.target.value === '' ? null : event.target.value);
        },
      };
      return (
        <FieldFrame
          id={id}
          {...frame}
          count={charCount(text)}
          max={numberOption(spec['max']) ?? TEXT_MAX}
        >
          {spec['multiline'] === true ? <Textarea rows={3} {...common} /> : <Input {...common} />}
        </FieldFrame>
      );
    }
    case 'rich_text':
      return (
        <FieldFrame {...frame}>
          <RichField label={label} value={value} onChange={onChange} disabled={disabled} />
        </FieldFrame>
      );
    case 'number':
      return (
        <FieldFrame id={id} {...frame}>
          <Input
            id={id}
            inputMode="decimal"
            className="num max-w-40"
            value={typeof value === 'number' ? String(value) : textValue(value)}
            disabled={disabled}
            {...invalid}
            onChange={(event) => {
              const text = event.target.value.trim().replace(',', '.');
              // An unfinished number stays as typed; the API says what is wrong with it.
              onChange(
                text === '' ? null : /^-?\d+(\.\d*[1-9])?$/.test(text) ? Number(text) : text,
              );
            }}
            onBlur={() => {
              if (typeof value === 'string' && Number.isFinite(Number(value)))
                onChange(Number(value));
            }}
          />
        </FieldFrame>
      );
    case 'boolean':
      return (
        <FieldFrame id={id} {...frame}>
          <Switch
            id={id}
            checked={typeof value === 'boolean' ? value : spec['default'] === true}
            disabled={disabled}
            onCheckedChange={onChange}
          />
        </FieldFrame>
      );
    case 'select':
      return (
        <FieldFrame id={id} {...frame}>
          <SelectInput
            id={id}
            spec={spec}
            value={value}
            onChange={onChange}
            disabled={disabled}
            invalid={problem !== undefined}
            language={env.language}
          />
        </FieldFrame>
      );
    case 'date_time':
      return (
        <FieldFrame {...frame}>
          <DateTimeInput
            mode="datetime"
            label={label}
            value={textValue(value)}
            timeZone={env.timeZone}
            disabled={disabled}
            invalid={problem !== undefined}
            onChange={(next) => {
              onChange(next === '' ? null : next);
            }}
          />
        </FieldFrame>
      );
    case 'asset':
      return <AssetField {...props} help={help} />;
    case 'link':
      return <LinkField {...props} help={help} />;
    case 'product':
      return <ProductField {...props} help={help} />;
    case 'product_list':
      return <ProductListField {...props} help={help} />;
    case 'category':
    case 'collection':
    case 'brand':
    case 'page':
      return (
        <FieldFrame {...frame}>
          <EntityField
            type={spec.type}
            label={label}
            client={env.client}
            value={textValue(recordOf(value)['id']) || null}
            disabled={disabled}
            invalid={problem !== undefined}
            onChange={(next) => {
              onChange(next === null ? null : { id: next });
            }}
          />
        </FieldFrame>
      );
    case 'list':
      return <ListField {...props} help={help} />;
    default:
      return null;
  }
}

function SelectInput({
  id,
  spec,
  value,
  onChange,
  disabled,
  invalid,
  language,
}: {
  id: string;
  spec: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  invalid: boolean;
  language: string;
}) {
  const t = useT();
  const fallback = textValue(spec['default']);
  const options = (Array.isArray(spec['options']) ? spec['options'] : []).map(recordOf);
  return (
    <Select
      id={id}
      value={textValue(value) || fallback}
      disabled={disabled}
      invalid={invalid}
      onValueChange={(next) => {
        onChange(next === '' ? null : next);
      }}
      options={[
        // With a default there is always a value, so nothing to clear to.
        ...(fallback === '' ? [{ value: '', label: t(m.fields.none) }] : []),
        ...options.map((option) => {
          const key = textValue(option['value']);
          return { value: key, label: labelText(option['label'], language, key) };
        }),
      ]}
    />
  );
}

/** The blocks the editor can show and write back; anything else would be lost on save. */
const EDITABLE_BLOCKS = new Set(['paragraph', 'header', 'list', 'quote', 'delimiter']);

/** A rich text; a document with other blocks is shown as it is. */
export function RichField({
  label,
  value,
  onChange,
  disabled,
}: {
  label: string;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
}) {
  const t = useT();
  const blocks = recordOf(value)['blocks'];
  const locked =
    Array.isArray(blocks) &&
    blocks.some((block) => !EDITABLE_BLOCKS.has(textValue(recordOf(block)['type'])));
  return (
    <>
      <RichTextEditor
        label={label}
        value={docFromBlocks(value)}
        readOnly={disabled || locked}
        onChange={(doc) => {
          onChange(blocksFromDoc(doc));
        }}
      />
      {locked ? <p className="text-muted-fg text-xs">{t(m.fields.richLocked)}</p> : null}
    </>
  );
}

type Item = Values & { id: string };

function ListField({
  path,
  label,
  help,
  spec,
  value,
  onChange,
  disabled,
  problems,
  env,
}: ValueFieldProps & { help: string | undefined }) {
  const t = useT();
  // Items the server has not seen get an id of this page; the save replaces it (BR-F27-13).
  const [added, setAdded] = useState(0);
  const items = (Array.isArray(value) ? value : []) as Item[];
  const max = numberOption(spec['max']) ?? LIST_MAX;
  const specs = fieldsOf(recordOf(spec['item']));
  const set = (next: Item[]) => {
    onChange(next.length === 0 ? null : next);
  };
  const shift = (index: number, by: -1 | 1) => {
    const next = [...items];
    const [item] = next.splice(index, 1);
    if (item) next.splice(index + by, 0, item);
    set(next);
  };
  return (
    <FieldFrame
      label={label}
      required={spec['required'] === true}
      help={help}
      problem={problemOf(problems, path, ['['])}
      count={items.length}
      max={max}
    >
      <ol className="flex flex-col gap-2">
        {items.map((item, index) => {
          const name = t(m.fields.itemName, { name: label, position: index + 1 });
          return (
            <li key={item.id} className="border-border flex flex-col gap-3 rounded-md border p-3">
              <div className="flex items-center gap-1">
                <span className="num text-muted-fg flex-1 text-xs font-medium">{index + 1}</span>
                {disabled ? null : (
                  <>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === 0}
                      aria-label={t(m.zones.moveUp, { name })}
                      onClick={() => {
                        shift(index, -1);
                      }}
                    >
                      <ChevronUp className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === items.length - 1}
                      aria-label={t(m.zones.moveDown, { name })}
                      onClick={() => {
                        shift(index, 1);
                      }}
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      aria-label={t(m.zones.remove, { name })}
                      onClick={() => {
                        set(items.filter((entry) => entry !== item));
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </>
                )}
              </div>
              <FieldList
                specs={specs}
                values={item}
                prefix={`${path}[${String(index)}].`}
                disabled={disabled}
                problems={problems}
                env={env}
                onChange={(key, next) => {
                  const changed = (
                    next === null ? omit(item, key) : { ...item, [key]: next }
                  ) as Item;
                  set(items.map((entry) => (entry === item ? changed : entry)));
                }}
              />
            </li>
          );
        })}
      </ol>
      {disabled || items.length >= max ? null : (
        <div>
          <Button
            size="sm"
            aria-label={t(m.fields.itemAddTo, { name: label })}
            onClick={() => {
              setAdded(added + 1);
              set([...items, { id: `new-${String(added)}-${String(items.length)}` }]);
            }}
          >
            {t(m.fields.itemAdd)}
          </Button>
        </div>
      )}
    </FieldFrame>
  );
}

/** The generated fields of a section, a block or a list item. Retired fields show while filled. */
export function FieldList({
  specs,
  values,
  prefix = '',
  onChange,
  disabled,
  problems,
  env,
}: {
  specs: FieldSpecs;
  values: Values;
  prefix?: string;
  onChange: (key: string, value: unknown) => void;
  disabled: boolean;
  problems: FieldProblems;
  env: FieldEnv;
}) {
  return Object.entries(specs)
    .filter(([key, spec]) => spec['deprecated'] !== true || (values[key] ?? null) !== null)
    .map(([key, spec]) => (
      <ValueField
        key={key}
        path={`${prefix}${key}`}
        label={fieldLabel(spec, env.language, key)}
        spec={spec}
        value={values[key]}
        onChange={(value) => {
          onChange(key, value);
        }}
        disabled={disabled}
        problems={problems}
        env={env}
      />
    ));
}
