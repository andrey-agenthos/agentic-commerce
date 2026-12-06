import { useFormContext, useWatch } from 'react-hook-form';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { editorMessages as m } from '../../lib/editor-messages';
import { CheckboxField, TextField } from './fields';

/** Slug, SEO title and description with counters, keywords, noindex, canonical URL and the snippet preview (§12.3.6). */
export function SeoCard({ slugEditable }: { slugEditable: boolean }) {
  const t = useT();
  const { control } = useFormContext();
  const [name, slug, title, description, noindex] = useWatch({
    control,
    name: ['name', 'slug', 'seo.title', 'seo.description', 'seo.noindex'],
  }) as [string, string, string, string, boolean];
  const shownTitle = (title !== '' ? title : name).slice(0, 60);
  return (
    <Card title={t(m.cards.seo)} control={control} fields={['slug', 'slug_auto', 'seo']}>
      <section
        aria-label={t(m.seo.previewTitle)}
        className="border-border bg-bg flex flex-col gap-0.5 rounded-md border p-3"
      >
        <span className="text-muted-fg text-xs">{t(m.seo.previewUrl, { slug: slug || '…' })}</span>
        <span className="text-info-fg text-base">
          {shownTitle === '' ? t(m.seo.previewEmpty) : shownTitle}
        </span>
        <span className="text-muted-fg text-sm">{description.slice(0, 160)}</span>
      </section>
      <CheckboxField name="slug_auto" label={t(m.fields.slugAuto)} />
      <TextField
        name="slug"
        label={t(m.fields.slug)}
        mono
        disabled={!slugEditable}
        hint={slugEditable ? t(m.fields.slugRedirect) : undefined}
      />
      <TextField name="seo.title" label={t(m.fields.seoTitle)} max={70} warnAt={60} />
      <TextField
        name="seo.description"
        label={t(m.fields.seoDescription)}
        max={300}
        warnAt={160}
        multiline
      />
      <TextField name="seo.keywords" label={t(m.fields.keywords)} />
      <TextField name="seo.canonical_url" label={t(m.fields.canonical)} inputMode="url" />
      <CheckboxField
        name="seo.noindex"
        label={t(m.fields.noindex)}
        hint={noindex ? t(m.fields.noindexWarning) : undefined}
      />
    </Card>
  );
}
