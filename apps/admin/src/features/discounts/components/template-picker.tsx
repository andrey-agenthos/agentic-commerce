import { PROMOTION_TYPES } from '@commerce/contracts';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input } from '../../../shared/ui';
import { TEMPLATES, type PromotionType, type Template } from '../lib/builder';
import { builderMessages as m } from '../lib/builder-messages';
import { discountsMessages } from '../lib/messages';

const CATEGORIES = ['products', 'orders', 'shipping', 'gifts', 'multi_buy'] as const;
const templateLabel = (id: string) =>
  (m.picker.templates as Record<string, typeof m.picker.title>)[id] ?? m.picker.title;
const templateExample = (id: string) =>
  (m.picker.examples as Record<string, typeof m.picker.title>)[id] ?? m.picker.title;

type Props = {
  onPick: (template: Template) => void;
  onScratch: (type: PromotionType) => void;
};

/** Step 0 of the builder (F13 §12.2): template cards grouped by kind, search, start from scratch. */
export function TemplatePicker({ onPick, onScratch }: Props) {
  const t = useT();
  const [query, setQuery] = useState('');
  const needle = query.trim().toLowerCase();
  const matches = (template: Template) =>
    needle === '' ||
    t(templateLabel(template.id)).toLowerCase().includes(needle) ||
    t(templateExample(template.id)).toLowerCase().includes(needle);

  const groups = CATEGORIES.map((category) => ({
    category,
    templates: TEMPLATES.filter((item) => item.category === category && matches(item)),
  })).filter((group) => group.templates.length > 0);

  return (
    <div className="flex flex-col gap-6">
      <div className="flex items-center gap-4">
        <h2 className="text-base font-semibold">{t(m.picker.title)}</h2>
        <Input
          aria-label={t(m.picker.search)}
          placeholder={t(m.picker.search)}
          className="ml-auto w-64"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
          }}
        />
      </div>
      {groups.length === 0 ? <p className="text-muted-fg text-sm">{t(m.picker.noMatch)}</p> : null}
      {groups.map((group) => (
        <section key={group.category} aria-label={t(m.picker.categories[group.category])}>
          <h3 className="text-muted-fg mb-2 text-xs font-semibold uppercase">
            {t(m.picker.categories[group.category])}
          </h3>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {group.templates.map((template) => (
              <Button
                key={template.id}
                variant="secondary"
                className="h-auto flex-col items-start gap-1 p-4 text-left whitespace-normal"
                onClick={() => {
                  onPick(template);
                }}
              >
                <span className="font-semibold">{t(templateLabel(template.id))}</span>
                <span className="text-muted-fg text-xs font-normal">
                  {t(templateExample(template.id))}
                </span>
              </Button>
            ))}
          </div>
        </section>
      ))}
      <section aria-label={t(m.picker.scratch)} className="flex flex-col gap-2">
        <h3 className="text-muted-fg text-xs font-semibold uppercase">{t(m.picker.scratch)}</h3>
        <p className="text-muted-fg text-xs">{t(m.picker.scratchBody)}</p>
        <div className="flex flex-wrap gap-2">
          {PROMOTION_TYPES.map((type) => (
            <Button
              key={type}
              size="sm"
              variant="ghost"
              onClick={() => {
                onScratch(type);
              }}
            >
              {t(discountsMessages.types[type])}
            </Button>
          ))}
        </div>
      </section>
    </div>
  );
}
