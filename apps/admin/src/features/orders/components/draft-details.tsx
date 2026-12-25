import { callOperation } from '@commerce/api-client';
import { draftOrderUpdate } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, Textarea } from '../../../shared/ui';
import { draftMessages as m } from '../lib/draft-messages';
import type { DraftEditor } from './draft-cards';

const tagsOf = (text: string) => [
  ...new Set(
    text
      .split(',')
      .map((tag) => tag.trim())
      .filter((tag) => tag !== ''),
  ),
];

/** §12.6 the customer's note, the language of the order and its tags. */
export function DraftDetails({
  editor,
  locales,
  language,
}: {
  editor: DraftEditor;
  /** The content languages of the environment. */
  locales: readonly string[];
  /** The dashboard language, for the names of the languages. */
  language: string;
}) {
  const t = useT();
  const { client, draft, busy, canWrite, change } = editor;
  const [note, setNote] = useState<string | null>(null);
  const [tags, setTags] = useState<string | null>(null);
  const names = new Intl.DisplayNames([language], { type: 'language' });
  const currentTags = draft.tags.join(', ');
  const changes = {
    ...(note !== null && note.trim() !== (draft.customer_note ?? '')
      ? { customer_note: note.trim() === '' ? null : note.trim() }
      : {}),
    ...(tags !== null && tagsOf(tags).join(', ') !== currentTags ? { tags: tagsOf(tags) } : {}),
  };
  const update = (values: typeof changes & { customer_locale?: string }) =>
    change((version) =>
      callOperation(client, draftOrderUpdate, {
        id: draft.id,
        expected_version: version,
        ...values,
      }),
    );

  return (
    <section className="border-border flex flex-col gap-3 rounded-lg border p-3 text-sm">
      <h2 className="font-semibold">{t(m.details.title)}</h2>
      <label className="flex flex-col gap-1">
        <span>{t(m.details.customerNote)}</span>
        <Textarea
          rows={3}
          maxLength={3000}
          disabled={!canWrite || busy}
          value={note ?? draft.customer_note ?? ''}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </label>
      <label className="flex flex-col gap-1">
        <span>{t(m.details.tags)}</span>
        <Input
          disabled={!canWrite || busy}
          value={tags ?? currentTags}
          onChange={(event) => {
            setTags(event.target.value);
          }}
        />
      </label>
      {canWrite && Object.keys(changes).length > 0 ? (
        <Button
          size="sm"
          className="self-start"
          disabled={busy}
          onClick={() => {
            void update(changes).then((done) => {
              if (!done) return;
              setNote(null);
              setTags(null);
            });
          }}
        >
          {t(m.details.save)}
        </Button>
      ) : null}
      <div className="flex flex-col gap-1">
        <span>{t(m.details.locale)}</span>
        <Select
          aria-label={t(m.details.locale)}
          disabled={!canWrite || busy}
          value={draft.customer_locale}
          options={[...new Set([...locales, draft.customer_locale])].map((code) => ({
            value: code,
            label: names.of(code) ?? code,
          }))}
          onValueChange={(customer_locale) => {
            void update({ customer_locale });
          }}
        />
      </div>
    </section>
  );
}
