import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  AudienceDefinitionSchema,
  phrasesFor,
  readAudience,
  segmentCreate,
  segmentUpdate,
  writeAudience,
  type AudienceRow,
  type PhraseCategory,
  type Segment,
} from '@commerce/contracts';
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { useDebounced } from '../../../shared/inputs/use-debounced';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
  Input,
  Select,
} from '../../../shared/ui';
import { previewQuery } from '../api/queries';
import { audienceMessages as m } from '../lib/messages';
import { definitionOf, isComplete, newRow } from '../lib/rows';
import { PhraseSentence, type SlotContext } from './phrase-row';

const CATEGORIES: readonly Exclude<PhraseCategory, 'check'>[] = [
  'orders',
  'purchases',
  'customer',
  'email',
];

type Line = { id: number; row: AudienceRow };

type Props = {
  context: SlotContext;
  /** The saved audience being edited; null to make a new one. */
  segment: Segment | null;
  technical: boolean;
  onSaved: (segment: Segment) => void;
};

/** F19 §12.6 audience screen: sentences on the left, who they pick on the right. */
export function AudienceBuilder({ context, segment, technical, onSaved }: Props) {
  const t = useT();
  const queryClient = useQueryClient();
  const { client, environmentId } = context;
  const writable = !context.disabled;
  const [initial] = useState(() =>
    segment ? readAudience(segment.definition) : { match: 'all' as const, rows: [] },
  );
  const [name, setName] = useState(segment?.name ?? '');
  const [match, setMatch] = useState<'all' | 'any'>(initial.match);
  const [lines, setLines] = useState<Line[]>(() => initial.rows.map((row, id) => ({ id, row })));
  const [version, setVersion] = useState(segment?.version);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const rows = lines.map((line) => line.row);
  const complete = rows.every(isComplete);

  const change = (next: Line[]) => {
    setSaved(false);
    setLines(next);
  };
  const save = useMutation({
    mutationFn: () => {
      const definition = writeAudience(match, rows);
      const scoped = { ...client, environmentId };
      return segment
        ? callOperation(scoped, segmentUpdate, {
            id: segment.id,
            name,
            definition,
            ...(version === undefined ? {} : { expected_version: version }),
          })
        : callOperation(scoped, segmentCreate, { name, definition });
    },
    onSuccess: async (result) => {
      setVersion(result.version);
      setSaved(true);
      await queryClient.invalidateQueries();
      onSaved(result);
    },
    onError: (error: unknown) => {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    },
  });

  return (
    <div className="flex flex-col gap-4 lg:flex-row lg:items-start">
      <form
        className="flex min-w-0 flex-1 flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          setProblem(null);
          save.mutate();
        }}
      >
        <label className="flex max-w-md flex-col gap-1 text-sm">
          {t(m.name)}
          <Input
            required
            maxLength={120}
            disabled={!writable}
            value={name}
            onChange={(event) => {
              setSaved(false);
              setName(event.target.value);
            }}
          />
        </label>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span>{t(m.match)}</span>
          <Select
            aria-label={t(m.match)}
            className="w-56!"
            disabled={!writable}
            value={match}
            onValueChange={(value) => {
              setSaved(false);
              setMatch(value === 'any' ? 'any' : 'all');
            }}
            options={[
              { value: 'all', label: t(m.matchAll) },
              { value: 'any', label: t(m.matchAny) },
            ]}
          />
        </div>
        {lines.length === 0 ? <p className="text-muted-fg text-sm">{t(m.everyone)}</p> : null}
        <ul className="flex flex-col gap-2">
          {lines.map(({ id, row }, index) => (
            <li
              key={id}
              aria-label={t(m.sentence, { number: String(index + 1) })}
              className="border-border bg-panel flex items-start justify-between gap-2 rounded-lg border p-3 text-sm"
            >
              <div className="flex min-w-0 flex-col gap-1">
                {row.kind === 'custom' ? (
                  <>
                    <span>{t(m.customRule)}</span>
                    {technical ? (
                      <code className="text-muted-fg text-xs break-all">
                        {JSON.stringify(row.node)}
                      </code>
                    ) : null}
                  </>
                ) : (
                  <PhraseSentence
                    phrase={row.phrase}
                    values={row.values}
                    context={context}
                    onChange={(values) => {
                      change(
                        lines.map((line) =>
                          line.id === id ? { id, row: { ...row, values } } : line,
                        ),
                      );
                    }}
                  />
                )}
                {isComplete(row) ? null : (
                  <span className="text-muted-fg text-xs">{t(m.incomplete)}</span>
                )}
              </div>
              {writable ? (
                <Button
                  variant="ghost"
                  size="sm"
                  aria-label={t(m.removeSentence, { number: String(index + 1) })}
                  onClick={() => {
                    change(lines.filter((line) => line.id !== id));
                  }}
                >
                  <X aria-hidden="true" className="size-4" />
                </Button>
              ) : null}
            </li>
          ))}
        </ul>
        {writable ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button className="self-start">{t(m.addSentence)}</Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="max-h-[60vh] max-w-[90vw] overflow-auto">
              {CATEGORIES.map((category) => (
                <div key={category}>
                  <DropdownMenuLabel>{t(m.category[category])}</DropdownMenuLabel>
                  {phrasesFor('audience')
                    .filter((phrase) => phrase.category === category)
                    .map((phrase) => (
                      <DropdownMenuItem
                        key={phrase.key}
                        onSelect={() => {
                          const row = newRow(phrase, {
                            currency: context.currencies[0] ?? 'EUR',
                            language: context.languages[0] ?? 'en',
                          });
                          const id = lines.reduce((top, line) => Math.max(top, line.id), -1) + 1;
                          change([...lines, { id, row }]);
                        }}
                      >
                        {t(phrase.message, blanks(phrase.slots))}
                      </DropdownMenuItem>
                    ))}
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : null}
        {problem !== null ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {saved ? (
          <p role="status" className="text-ok-fg text-sm">
            {t(m.saved)}
          </p>
        ) : null}
        {writable ? (
          <Button
            type="submit"
            variant="primary"
            className="self-start"
            disabled={save.isPending || !complete || name.trim() === ''}
          >
            {t(m.save)}
          </Button>
        ) : null}
      </form>
      <SizePanel client={client} environmentId={environmentId} match={match} rows={rows} />
    </div>
  );
}

/** The sentence as a menu entry: every field shown as "…". */
function blanks(slots: Readonly<Record<string, { type: string }>>) {
  return Object.fromEntries(
    Object.entries(slots).flatMap(([name, slot]) =>
      slot.type === 'integer'
        ? [
            [name, '…'],
            [`${name}_count`, 2],
          ]
        : [[name, '…']],
    ),
  ) as Record<string, string | number>;
}

function SizePanel(props: {
  client: ApiClientOptions;
  environmentId: string;
  match: 'all' | 'any';
  rows: AudienceRow[];
}) {
  const t = useT();
  const text = useDebounced(JSON.stringify(definitionOf(props.match, props.rows)), 600);
  const preview = useQuery({
    ...previewQuery(
      props.client,
      props.environmentId,
      AudienceDefinitionSchema.parse(JSON.parse(text)),
    ),
    placeholderData: keepPreviousData,
  });

  return (
    <section
      aria-label={t(m.size)}
      className="border-border bg-panel flex flex-col gap-2 rounded-lg border p-4 lg:w-80"
    >
      <h2 className="text-sm font-medium">{t(m.size)}</h2>
      {preview.isError ? (
        <p role="alert" className="text-bad-fg text-sm">
          {t(m.countFailed)}
        </p>
      ) : preview.data === undefined ? (
        <p role="status" className="text-muted-fg text-sm">
          {t(m.counting)}
        </p>
      ) : (
        <div aria-live="polite" className="flex flex-col gap-2">
          <p className="num text-2xl font-semibold">
            {t(m.customers, { count: preview.data.count })}
          </p>
          <p className="text-muted-fg text-sm">
            {t(m.canReceive, { count: preview.data.reachable.email })}
          </p>
          {preview.data.sample.length > 0 ? (
            <>
              <h3 className="mt-2 text-xs font-medium">{t(m.some)}</h3>
              <ul className="flex flex-col gap-1 text-sm">
                {preview.data.sample.map((person) => (
                  <li key={person.customer_id} className="flex flex-col">
                    <span>{person.name ?? person.email_masked}</span>
                    {person.name ? (
                      <span className="text-muted-fg text-xs">{person.email_masked}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : null}
        </div>
      )}
    </section>
  );
}
