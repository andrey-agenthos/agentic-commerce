import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import { pageTranslate, type Page } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode } from 'react';
import { Controller, useForm, type Control } from 'react-hook-form';
import { blocksFromDoc, docFromBlocks } from '../../attributes';
import { Field, UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { RichTextEditor } from '../../../shared/inputs';
import { Button, Input, StatusBadge, Textarea, useToast } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';
import type { PageText } from '../lib/page-attributes';

const m = contentMessages.editor;

type RichText = Parameters<typeof RichTextEditor>[0]['value'];
type Values = {
  title: string;
  slug: string;
  content: RichText;
  excerpt: string;
  seo_title: string;
  seo_description: string;
  /** Plain texts of attributes, by attribute id. */
  plain: Record<string, string>;
  /** Rich texts of attributes, by attribute id. */
  rich: Record<string, RichText>;
};

export type TranslationState = 'missing' | 'draft' | 'outdated' | 'translated';

export function translationState(page: Page, locale: string): TranslationState {
  const row = page.translations.find((item) => item.locale === locale);
  if (!row) return 'missing';
  if (row.status === 'draft') return 'draft';
  return row.is_outdated ? 'outdated' : 'translated';
}

const TONES = { missing: 'neutral', draft: 'info', outdated: 'warn', translated: 'ok' } as const;

const optional = (text: string) => (text.trim() === '' ? null : text.trim());

/** Source on the left, the field of the translation on the right (F21 §12.4 translation mode). */
function Pair({
  source,
  onCopy,
  children,
}: {
  source: ReactNode;
  onCopy: (() => void) | null;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <div className="grid grid-cols-1 gap-x-6 gap-y-2 md:grid-cols-2">
      <div className="bg-subtle flex min-w-0 flex-col items-start gap-1 rounded p-3 text-sm">
        <div className="w-full whitespace-pre-wrap">{source ?? t(m.translation.empty)}</div>
        {source !== null && onCopy ? (
          <Button type="button" size="sm" variant="ghost" onClick={onCopy}>
            {t(m.translation.copy)}
          </Button>
        ) : null}
      </div>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

/** A rich text: the original, and the editor of the translation. */
function RichPair({
  name,
  label,
  source,
  control,
  canWrite,
  onCopy,
}: {
  name: 'content' | `rich.${string}`;
  label: string;
  source: Page['content'];
  control: Control<Values>;
  canWrite: boolean;
  onCopy: (value: RichText) => void;
}) {
  const t = useT();
  /** The editor reads its content on mount; copying the source mounts it again. */
  const [copies, setCopies] = useState(0);
  return (
    <Pair
      source={
        source === null ? null : (
          <RichTextEditor
            label={t(m.translation.sourceContent, { name: label })}
            value={docFromBlocks(source)}
            onChange={() => undefined}
            readOnly
          />
        )
      }
      onCopy={
        canWrite
          ? () => {
              onCopy(docFromBlocks(source));
              setCopies(copies + 1);
            }
          : null
      }
    >
      <Controller
        control={control}
        name={name}
        render={({ field }) => (
          <RichTextEditor
            key={copies}
            label={label}
            value={field.value}
            onChange={field.onChange}
            readOnly={!canWrite}
          />
        )}
      />
    </Pair>
  );
}

/** One language of a page. Mount it with a key of locale and page version. */
export function PageTranslationForm({
  page,
  locale,
  language,
  client,
  canWrite,
  texts,
}: {
  page: Page;
  locale: string;
  /** The name of the language. */
  language: string;
  client: ApiClientOptions & { environmentId: string };
  canWrite: boolean;
  /** The texts the page holds in attributes. */
  texts: readonly PageText[];
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [problem, setProblem] = useState<string | null>(null);
  const row = page.translations.find((item) => item.locale === locale);
  const state = translationState(page, locale);
  const { register, control, handleSubmit, setValue, formState } = useForm<Values>({
    defaultValues: {
      title: row?.title ?? '',
      slug: row?.slug ?? '',
      content: docFromBlocks(row?.content ?? null),
      excerpt: row?.excerpt ?? '',
      seo_title: row?.seo_title ?? '',
      seo_description: row?.seo_description ?? '',
      plain: Object.fromEntries(
        (row?.attributes ?? []).map((text) => [text.attribute_id, text.plain_text ?? '']),
      ),
      rich: Object.fromEntries(
        (row?.attributes ?? []).map((text) => [text.attribute_id, docFromBlocks(text.rich_text)]),
      ),
    },
  });
  const guard = useUnsavedGuard(formState.isDirty && !formState.isSubmitting);
  const save = (status: 'draft' | 'published') =>
    handleSubmit(async (values) => {
      setProblem(null);
      try {
        await callOperation(client, pageTranslate, {
          id: page.id,
          locale,
          title: optional(values.title),
          slug: optional(values.slug),
          content: blocksFromDoc(values.content),
          excerpt: optional(values.excerpt),
          seo_title: optional(values.seo_title),
          seo_description: optional(values.seo_description),
          attributes: texts.map(({ attribute: { id, input_type } }) =>
            input_type === 'rich_text'
              ? { attribute: id, rich_text: blocksFromDoc(values.rich[id] ?? null) }
              : { attribute: id, plain_text: optional(values.plain[id] ?? '') },
          ),
          status,
        });
        await queryClient.invalidateQueries();
        toast.show({ message: t(m.translation.saved, { language }) });
      } catch (error) {
        const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
        setProblem(first ? first.message : t(m.failed));
      }
    });
  const copy = (
    name: Exclude<keyof Values, 'content' | 'plain' | 'rich'> | `plain.${string}`,
    source: string | null,
  ) =>
    canWrite
      ? () => {
          setValue(name, source ?? '', { shouldDirty: true });
        }
      : null;
  const id = (name: string) => `page-${locale}-${name}`;

  return (
    <>
      <form
        noValidate
        aria-label={t(m.translation.form, { language })}
        className="flex max-w-6xl flex-col gap-4 p-6"
        onSubmit={(event) => {
          void save('published')(event);
        }}
      >
        <div className="flex flex-wrap items-center gap-3">
          <StatusBadge tone={TONES[state]}>{t(m.translation.states[state])}</StatusBadge>
          <p className="text-muted-fg text-sm">
            {t(state === 'outdated' ? m.translation.outdated : m.translation.hint)}
          </p>
          {canWrite ? (
            <span className="ml-auto flex gap-2">
              <Button
                type="button"
                disabled={formState.isSubmitting}
                onClick={() => {
                  void save('draft')();
                }}
              >
                {t(m.translation.saveDraft)}
              </Button>
              <Button type="submit" variant="primary" disabled={formState.isSubmitting}>
                {t(m.translation.publish)}
              </Button>
            </span>
          ) : null}
        </div>
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        <Pair source={page.title} onCopy={copy('title', page.title)}>
          <Field id={id('title')} label={t(m.title)}>
            <Input id={id('title')} disabled={!canWrite} {...register('title')} />
          </Field>
        </Pair>
        <Pair source={page.slug} onCopy={copy('slug', page.slug)}>
          <Field id={id('slug')} label={t(m.slug)} hint={t(m.translation.slugHint)}>
            <Input id={id('slug')} className="num" disabled={!canWrite} {...register('slug')} />
          </Field>
        </Pair>
        <RichPair
          name="content"
          label={t(m.content)}
          source={page.content}
          control={control}
          canWrite={canWrite}
          onCopy={(value) => {
            setValue('content', value, { shouldDirty: true });
          }}
        />
        <Pair source={page.excerpt} onCopy={copy('excerpt', page.excerpt)}>
          <Field id={id('excerpt')} label={t(m.excerpt)}>
            <Textarea id={id('excerpt')} rows={2} disabled={!canWrite} {...register('excerpt')} />
          </Field>
        </Pair>
        {texts.map(({ attribute, plainText, richText }) =>
          attribute.input_type === 'rich_text' ? (
            <RichPair
              key={attribute.id}
              name={`rich.${attribute.id}`}
              label={attribute.name}
              source={richText}
              control={control}
              canWrite={canWrite}
              onCopy={(value) => {
                setValue(`rich.${attribute.id}`, value, { shouldDirty: true });
              }}
            />
          ) : (
            <Pair
              key={attribute.id}
              source={plainText}
              onCopy={copy(`plain.${attribute.id}`, plainText)}
            >
              <Field id={id(attribute.id)} label={attribute.name}>
                {attribute.input_config['multiline'] === true ? (
                  <Textarea
                    id={id(attribute.id)}
                    rows={3}
                    disabled={!canWrite}
                    {...register(`plain.${attribute.id}`)}
                  />
                ) : (
                  <Input
                    id={id(attribute.id)}
                    disabled={!canWrite}
                    {...register(`plain.${attribute.id}`)}
                  />
                )}
              </Field>
            </Pair>
          ),
        )}
        <Pair source={page.seo.title} onCopy={copy('seo_title', page.seo.title)}>
          <Field id={id('seo-title')} label={t(m.seoTitle)}>
            <Input id={id('seo-title')} disabled={!canWrite} {...register('seo_title')} />
          </Field>
        </Pair>
        <Pair source={page.seo.description} onCopy={copy('seo_description', page.seo.description)}>
          <Field id={id('seo-description')} label={t(m.seoDescription)}>
            <Textarea
              id={id('seo-description')}
              rows={2}
              disabled={!canWrite}
              {...register('seo_description')}
            />
          </Field>
        </Pair>
      </form>
      <UnsavedChangesDialog guard={guard} />
    </>
  );
}
