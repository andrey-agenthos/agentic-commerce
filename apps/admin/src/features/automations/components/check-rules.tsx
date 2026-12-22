import type { ApiClientOptions } from '@commerce/api-client';
import {
  AudienceNodeSchema,
  describeNode,
  phraseByKey,
  phrasesFor,
  type AudienceRow,
  type ConditionGroup,
} from '@commerce/contracts';
import { useState } from 'react';
import { blanks, isComplete, newRow, PhraseSentence, type SlotContext } from '../../audiences';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  Select,
} from '../../../shared/ui';
import { editorMessages as m } from '../lib/editor-messages';

/** The rules of a check as sentences; a rule no sentence matches stays exactly as it is. */
export function readRules(group: ConditionGroup | undefined): AudienceRow[] {
  return (group?.conditions ?? []).map((stored) => {
    const parsed = AudienceNodeSchema.safeParse(stored);
    const found = parsed.success ? describeNode(parsed.data, 'check') : null;
    return found
      ? { kind: 'phrase', phrase: found.phrase.key, values: found.values }
      : { kind: 'custom', node: stored as never };
  });
}

export function writeRules(
  before: ConditionGroup | undefined,
  op: 'and' | 'or',
  rows: AudienceRow[],
): ConditionGroup {
  return {
    type: 'group',
    op,
    ...(before?.negate === undefined ? {} : { negate: before.negate }),
    conditions: rows.map((row) => {
      if (row.kind === 'custom') return row.node;
      const phrase = phraseByKey(row.phrase);
      if (!phrase) throw new Error(`Unknown phrase ${row.phrase}`);
      return AudienceNodeSchema.parse(phrase.compile(row.values));
    }),
  };
}

type Props = {
  client: ApiClientOptions;
  environmentId: string;
  currencies: readonly string[];
  languages: readonly string[];
  disabled: boolean;
  value: ConditionGroup | undefined;
  onSave: (value: ConditionGroup) => void;
};

/** F19 §8.20.3: a *Check* step is built from the sentences marked for checks. */
export function CheckRules(props: Props) {
  const t = useT();
  const [op, setOp] = useState<'and' | 'or'>(props.value?.op ?? 'and');
  // Keys keep a sentence's fields with it when one above is removed.
  const [rows, setRows] = useState(() =>
    readRules(props.value).map((row, index) => ({ key: index, row })),
  );
  const context: SlotContext = {
    client: props.client,
    environmentId: props.environmentId,
    currencies: props.currencies,
    languages: props.languages,
    disabled: props.disabled,
  };
  const ready = rows.length > 0 && rows.every(({ row }) => isComplete(row));
  return (
    <div className="flex flex-col gap-3 text-sm">
      <div className="flex flex-col gap-1">
        <span>{t(m.matchLabel)}</span>
        <Select
          aria-label={t(m.matchLabel)}
          value={op}
          disabled={props.disabled}
          onValueChange={(value) => {
            setOp(value === 'or' ? 'or' : 'and');
          }}
          options={[
            { value: 'and', label: t(m.matchAll) },
            { value: 'or', label: t(m.matchAny) },
          ]}
        />
      </div>
      <ul className="flex flex-col gap-2">
        {rows.map(({ key, row }) => (
          <li key={key} className="border-border flex flex-col gap-1 rounded-md border p-2">
            {row.kind === 'custom' ? (
              <span className="text-muted-fg">{t(m.customRule)}</span>
            ) : (
              <PhraseSentence
                phrase={row.phrase}
                values={row.values}
                context={context}
                onChange={(values) => {
                  setRows(
                    rows.map((item) =>
                      item.key === key ? { key, row: { ...row, values } } : item,
                    ),
                  );
                }}
              />
            )}
            {props.disabled ? null : (
              <Button
                variant="ghost"
                size="sm"
                className="self-end"
                onClick={() => {
                  setRows(rows.filter((item) => item.key !== key));
                }}
              >
                {t(m.removeSentence)}
              </Button>
            )}
          </li>
        ))}
      </ul>
      {props.disabled ? null : (
        <div className="flex flex-wrap gap-2">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button>{t(m.addSentence)}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="max-h-72 overflow-auto">
              {phrasesFor('check').map((phrase) => (
                <DropdownMenuItem
                  key={phrase.key}
                  onSelect={() => {
                    const row = newRow(phrase, {
                      currency: props.currencies[0] ?? 'EUR',
                      language: props.languages[0] ?? 'en',
                    });
                    const key = rows.reduce((max, item) => Math.max(max, item.key), -1) + 1;
                    setRows([...rows, { key, row }]);
                  }}
                >
                  {t(phrase.message, blanks(phrase.slots))}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button
            variant="primary"
            disabled={!ready}
            onClick={() => {
              props.onSave(
                writeRules(
                  props.value,
                  op,
                  rows.map((item) => item.row),
                ),
              );
            }}
          >
            {t(m.saveRules)}
          </Button>
        </div>
      )}
    </div>
  );
}
