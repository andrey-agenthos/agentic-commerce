import { TriangleAlert, SlidersHorizontal } from 'lucide-react';
import type { CellContext } from '../../../shared/list';
import { useFormat, useT } from '../../../shared/i18n';
import { StatusBadge, Tooltip } from '../../../shared/ui';
import { useChannels } from '../hooks/use-channels';
import { useCountries } from '../hooks/use-countries';
import { flagOf } from '../lib/flags';
import { shippingMessages as m } from '../lib/messages';
import type { ZoneRow } from '../lib/types';

const FLAGS_SHOWN = 6;

/** Name (the row link) with the Default and Inactive badges (F17 §12.1). */
export function NameCell({ row, context }: { row: ZoneRow; context: CellContext }) {
  const t = useT();
  return (
    <span className="flex items-center gap-2">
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
      {row.is_default ? <StatusBadge tone="info">{t(m.cells.default)}</StatusBadge> : null}
      {row.is_active ? null : <StatusBadge tone="neutral">{t(m.cells.inactive)}</StatusBadge>}
    </span>
  );
}

/** The first six countries as flags, "+n", and an icon when a row is narrowed (F17 §12.1). */
export function CountriesCell({ row }: { row: ZoneRow }) {
  const t = useT();
  const format = useFormat();
  const { name } = useCountries();
  if (row.is_default) {
    return <span className="text-muted-fg">{t(m.cells.rest)}</span>;
  }
  const shown = row.countries.slice(0, FLAGS_SHOWN);
  const rest = row.countries.length - shown.length;
  const restricted = row.countries.some((country) => country.specificity > 1);
  const all = format.list(row.countries.map((country) => name(country.country)));
  return (
    <Tooltip content={all}>
      <span className="flex items-center gap-1.5">
        {shown.map((country) => (
          <span key={country.country} className="num flex items-center gap-0.5">
            <span aria-hidden="true">{flagOf(country.country)}</span>
            {country.country}
          </span>
        ))}
        {rest > 0 ? (
          <span className="num text-muted-fg">{t(m.cells.more, { count: rest })}</span>
        ) : null}
        {restricted ? (
          <SlidersHorizontal
            role="img"
            aria-label={t(m.cells.restricted)}
            className="text-muted-fg size-3.5"
          />
        ) : null}
      </span>
    </Tooltip>
  );
}

export function ChannelsCell({ row }: { row: ZoneRow }) {
  const channels = useChannels();
  return (
    <span className="flex flex-wrap gap-1">
      {row.channel_ids.map((id) => {
        const channel = channels.find((item) => item.id === id);
        return (
          <StatusBadge key={id} tone="neutral">
            {channel?.code ?? id}
          </StatusBadge>
        );
      })}
    </span>
  );
}

/** The warehouse count; a red 0 with a warning when nothing ships to the zone. */
export function WarehousesCell({ row }: { row: ZoneRow }) {
  const t = useT();
  const format = useFormat();
  if (row.warehouse_ids.length > 0) return <span className="num">{row.warehouse_ids.length}</span>;
  return (
    <span className="text-bad-fg num flex items-center gap-1">
      {format.number(0)}
      <TriangleAlert role="img" aria-label={t(m.cells.noWarehouse)} className="size-3.5" />
    </span>
  );
}

export function MethodsCell({ row }: { row: ZoneRow }) {
  const t = useT();
  const format = useFormat();
  const text = format.list(
    row.methods.map((method) => `${method.name} (${t(rateLabel(method.rate_type))})`),
  );
  const count = <span className="num">{row.method_count}</span>;
  return row.methods.length === 0 ? count : <Tooltip content={text}>{count}</Tooltip>;
}

const RATE_KEYS: Record<string, keyof typeof m.methods.rateType> = {
  weight_based: 'weight',
  price_based: 'price',
  carrier_calculated: 'carrier',
  external_app: 'app',
};

export function rateLabel(rateType: string) {
  const key = RATE_KEYS[rateType] ?? rateType;
  return Object.hasOwn(m.methods.rateType, key)
    ? m.methods.rateType[key as keyof typeof m.methods.rateType]
    : m.methods.rateType.flat;
}
