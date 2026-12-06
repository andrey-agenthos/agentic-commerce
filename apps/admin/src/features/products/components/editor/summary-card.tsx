import type { Product } from '@commerce/contracts';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { StatusBadge } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';
import { productMessages } from '../../lib/messages';

const TONE = { draft: 'neutral', active: 'ok', archived: 'warn' } as const;

/** Status, rating, dates and the translation note (§12.3.9). */
export function SummaryCard({ product, locale }: { product: Product; locale: string }) {
  const t = useT();
  const date = (iso: string) =>
    new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
      new Date(iso),
    );
  return (
    <Card title={t(m.cards.summary)}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        <dt className="text-muted-fg">{t(m.summary.status)}</dt>
        <dd>
          <StatusBadge tone={TONE[product.status]}>
            {t(productMessages.status[product.status])}
          </StatusBadge>
        </dd>
        <dt className="text-muted-fg">{t(m.summary.rating)}</dt>
        <dd>
          {product.rating.average === null
            ? t(m.summary.noRating)
            : t(m.summary.ratingValue, {
                average: product.rating.average,
                count: product.rating.count,
              })}
        </dd>
        <dt className="text-muted-fg">{t(m.summary.created)}</dt>
        <dd>{date(product.created_at)}</dd>
        <dt className="text-muted-fg">{t(m.summary.updated)}</dt>
        <dd>{date(product.updated_at)}</dd>
      </dl>
      <p className="text-muted-fg text-xs">{t(m.summary.translationsNote)}</p>
    </Card>
  );
}
