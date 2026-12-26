import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Input, Select, Switch } from '../../../shared/ui';
import type { FieldSpec } from '../lib/draft';
import { ENTITY_TYPES, type EntityType } from '../lib/entities';
import { layoutsMessages as m } from '../lib/messages';
import { EntityField } from './entity-field';
import { FieldFrame } from './field-frame';
import {
  charCount,
  listOption,
  numberOption,
  problemOf,
  recordOf,
  textValue,
  type FieldEnv,
  type FieldProblems,
} from './field-support';

type Kind = EntityType | 'path' | 'url' | '';

const ENTITY_HREF = /^entity:([a-z]+)\/(.+)$/;

function kindOf(href: string): Kind {
  const type = ENTITY_HREF.exec(href)?.[1];
  if (type !== undefined) return type as EntityType;
  return href === '' ? '' : href.startsWith('/') ? 'path' : 'url';
}

/** §8.2 `link`: where it leads (an entity, a path of the shop or a web address), its text and tab. */
export function LinkField({
  path,
  label,
  help,
  spec,
  value,
  onChange,
  disabled,
  problems,
  env,
}: {
  path: string;
  label: string;
  help: string | undefined;
  spec: FieldSpec;
  value: unknown;
  onChange: (value: unknown) => void;
  disabled: boolean;
  problems: FieldProblems;
  env: FieldEnv;
}) {
  const t = useT();
  const id = useId();
  const link = recordOf(value);
  const href = textValue(link['href']);
  const text = textValue(link['label']);
  // The chosen kind while its target is still empty; a filled link says it itself.
  const [chosen, setChosen] = useState<Kind>('');
  const written = kindOf(href);
  const typing =
    (written === 'path' || written === 'url') && (chosen === 'path' || chosen === 'url');
  const kind = href === '' || typing ? chosen : written;
  const allow = spec['allow'] === undefined ? null : listOption(spec['allow']);
  const allows = (entry: string) => allow === null || allow.includes(entry);
  const types = spec['entity_types'] === undefined ? null : listOption(spec['entity_types']);
  const mode = typeof spec['label'] === 'string' ? spec['label'] : 'optional';
  const labelMax = numberOption(spec['label_max']) ?? 64;

  const change = (patch: { href?: string; label?: string; open_in_new_tab?: boolean }) => {
    const next = { href, label: text, open_in_new_tab: link['open_in_new_tab'] === true, ...patch };
    if (next.href === '' && next.label === '') onChange(null);
    else {
      onChange({
        href: next.href,
        ...(next.label === '' ? {} : { label: next.label }),
        ...(next.open_in_new_tab ? { open_in_new_tab: true } : {}),
      });
    }
  };

  const kinds: { value: Kind; label: string }[] = [
    { value: '', label: t(m.fields.linkNone) },
    ...(allows('entity')
      ? ENTITY_TYPES.filter((type) => types === null || types.includes(type)).map((type) => ({
          value: type,
          label: t(m.entities[type]),
        }))
      : []),
    ...(allows('path') ? [{ value: 'path' as const, label: t(m.fields.linkPath) }] : []),
    ...(allows('url') ? [{ value: 'url' as const, label: t(m.fields.linkUrl) }] : []),
  ];
  const labelProblem = problems[`${path}.label`];

  return (
    <FieldFrame
      label={label}
      required={spec['required'] === true}
      help={help}
      problem={problemOf(problems, path, ['.label'])}
    >
      <div className="border-border flex flex-col gap-3 rounded-md border p-3">
        <div className="grid gap-3 sm:grid-cols-[12rem_1fr]">
          <Select
            aria-label={t(m.fields.linkTo)}
            value={kind}
            disabled={disabled}
            onValueChange={(next) => {
              setChosen(next as Kind);
              if (next === '') onChange(null);
              else change({ href: '' });
            }}
            options={kinds}
          />
          {kind === '' ? null : kind === 'path' || kind === 'url' ? (
            <div className="flex flex-col gap-1">
              <Input
                aria-label={t(m.fields.linkAddress)}
                className="num"
                value={href}
                disabled={disabled}
                onChange={(event) => {
                  setChosen(kind);
                  change({ href: event.target.value.trim() });
                }}
              />
              <p className="text-muted-fg text-xs">
                {t(kind === 'path' ? m.fields.linkPathHint : m.fields.linkUrlHint)}
              </p>
            </div>
          ) : (
            <EntityField
              type={kind}
              label={t(m.entities[kind])}
              client={env.client}
              value={ENTITY_HREF.exec(href)?.[2] ?? null}
              removable={false}
              disabled={disabled}
              onChange={(picked) => {
                if (picked !== null) change({ href: `entity:${kind}/${picked}` });
              }}
            />
          )}
        </div>
        {mode === 'none' || (kind === '' && text === '') ? null : (
          <FieldFrame
            id={`${id}-label`}
            label={t(m.fields.linkLabel)}
            required={mode === 'required'}
            problem={labelProblem}
            count={charCount(text)}
            max={labelMax}
          >
            <Input
              id={`${id}-label`}
              value={text}
              disabled={disabled}
              aria-invalid={labelProblem === undefined ? undefined : true}
              onChange={(event) => {
                change({ label: event.target.value });
              }}
            />
          </FieldFrame>
        )}
        {kind === '' ? null : (
          <span className="flex items-center gap-2 text-sm">
            <Switch
              id={`${id}-tab`}
              checked={link['open_in_new_tab'] === true}
              disabled={disabled}
              onCheckedChange={(checked) => {
                change({ open_in_new_tab: checked });
              }}
            />
            <label htmlFor={`${id}-tab`}>{t(m.fields.linkNewTab)}</label>
          </span>
        )}
      </div>
    </FieldFrame>
  );
}
