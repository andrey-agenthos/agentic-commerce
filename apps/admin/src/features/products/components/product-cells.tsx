import { ImageOff } from 'lucide-react';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import type { CellContext } from '../../../shared/list';
import { StatusBadge, type StatusTone } from '../../../shared/ui';
import { channelEntry, daysUntil, formatMoney } from '../lib/format';
import { productMessages as m } from '../lib/messages';
import type { ProductRow } from '../lib/types';

const DASH = '—';

/** Thumbnail, name (the row link) and the kind badge of non-standard types (F07 §12.1). */
export function NameCell({ row, context }: { row: ProductRow; context: CellContext }) {
  const t = useT();
  const kind = row.product_type.kind;
  return (
    <span className="flex items-center gap-3">
      <span
        role="img"
        aria-label={t(m.cells.noThumbnail)}
        title={row.thumbnail ?? undefined}
        className="bg-subtle text-muted-fg flex size-10 shrink-0 items-center justify-center rounded"
      >
        <ImageOff aria-hidden="true" className="size-4" />
      </span>
      <a
        href={context.href}
        className="font-medium underline-offset-2 hover:underline"
        onClick={(event) => {
          if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
          event.preventDefault();
          context.onOpen(context.href);
        }}
      >
        {row.name}
      </a>
      {kind === 'standard' ? null : <StatusBadge tone="info">{t(m.kind[kind])}</StatusBadge>}
      {row.missing_required_count > 0 ? (
        <StatusBadge tone="warn">
          {t(m.cells.missingInfo, { count: row.missing_required_count })}
        </StatusBadge>
      ) : null}
    </span>
  );
}

const AVAILABILITY: Record<string, { label: MessageDescriptor; tone: StatusTone }> & {
  hidden: { label: MessageDescriptor; tone: StatusTone };
} = {
  available: { label: m.cells.availableNow, tone: 'ok' },
  scheduled: { label: m.cells.scheduled, tone: 'info' },
  coming_soon: { label: m.cells.comingSoon, tone: 'info' },
  hidden: { label: m.cells.hidden, tone: 'neutral' },
  expired: { label: m.cells.expired, tone: 'warn' },
};

/** One channel: its state; all channels: "3/4 published" (F07 §12.1). */
export function AvailabilityCell({ row, context }: { row: ProductRow; context: CellContext }) {
  const t = useT();
  if (!context.channel) {
    const published = row.channels.filter((item) => item.is_visible).length;
    return (
      <StatusBadge tone={published > 0 ? 'ok' : 'neutral'}>
        {t(m.cells.publishedOf, { published, total: row.channels.length })}
      </StatusBadge>
    );
  }
  const entry = row.channels.find((item) => item.channel === context.channelId);
  if (!entry) return <span className="text-muted-fg">{t(m.cells.notListed)}</span>;
  const state = AVAILABILITY[entry.availability] ?? AVAILABILITY.hidden;
  const date = entry.published_at
    ? new Intl.DateTimeFormat(context.formatting.locale, {
        dateStyle: 'medium',
        timeZone: context.formatting.timeZone,
      }).format(new Date(entry.published_at))
    : '';
  return <StatusBadge tone={state.tone}>{t(state.label, { date })}</StatusBadge>;
}

/** Min–max effective price of the channel; the base price struck through when on sale. */
export function PriceCell({ row, context }: { row: ProductRow; context: CellContext }) {
  const t = useT();
  const entry = channelEntry(row.channels, context.channelId);
  if (!entry?.price_min) return <span className="text-muted-fg">{DASH}</span>;
  const range = (min: string, max: string | null) =>
    max && max !== min
      ? t(m.cells.priceRange, {
          min: formatMoney(context.formatting.locale, entry.currency, min),
          max: formatMoney(context.formatting.locale, entry.currency, max),
        })
      : formatMoney(context.formatting.locale, entry.currency, min);
  const base = range(entry.price_min, entry.price_max);
  if (entry.is_on_sale && entry.discounted_price_min) {
    return (
      <span className="num flex items-baseline gap-2">
        <span>{range(entry.discounted_price_min, entry.discounted_price_max)}</span>
        <s className="text-muted-fg text-xs">{base}</s>
      </span>
    );
  }
  return <span className="num">{base}</span>;
}

/** Stock arrives with F10; until then the cell is a dash. */
export function StockCell() {
  return <span className="text-muted-fg">{DASH}</span>;
}

export function ProductTypeCell({ row }: { row: ProductRow }) {
  return <span>{row.product_type.name}</span>;
}

export function RatingCell({ row }: { row: ProductRow }) {
  const t = useT();
  return row.rating.average ? (
    <span className="num">
      {t(m.cells.rating, { average: row.rating.average, count: row.rating.count })}
    </span>
  ) : (
    <span className="text-muted-fg">{DASH}</span>
  );
}

export function PurgeInCell({ row, context }: { row: ProductRow; context: CellContext }) {
  const t = useT();
  return row.purge_after ? (
    <span className="num">
      {t(m.cells.daysLeft, { count: daysUntil(row.purge_after, context.now) })}
    </span>
  ) : (
    <span className="text-muted-fg">{DASH}</span>
  );
}
