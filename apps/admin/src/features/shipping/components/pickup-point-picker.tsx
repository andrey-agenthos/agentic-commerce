import { PICKUP_POINT_TYPES, type CarrierPickupPoint } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input, Select, StatusBadge, Switch } from '../../../shared/ui';
import { pickupPointSearchQuery, type PickupSearch } from '../api/queries';
import { useEnvironment } from '../hooks/use-environment';
import { carrierMessages as m } from '../lib/carrier-messages';

type Props = {
  provider: PickupSearch['provider'];
  defaultCountry?: string;
  selectedId?: string | null;
  /** Set to offer **Select** on each point (label dialog, draft orders, delivery change). */
  onSelect?: (point: CarrierPickupPoint) => void;
};

type Draft = {
  country: string;
  place: string;
  type: string;
  openNow: boolean;
  cod: boolean;
  allDay: boolean;
};

const ALL = 'all';

/** The search of a place: a postal code when it has a digit, else a city. */
function toSearch(provider: PickupSearch['provider'], draft: Draft): PickupSearch {
  const place = draft.place.trim();
  return {
    provider,
    country: draft.country.trim().toUpperCase(),
    ...(/\d/.test(place) ? { postal_code: place } : { city: place }),
    ...(draft.type === ALL ? {} : { types: draft.type }),
    ...(draft.openNow ? { open_now: true } : {}),
    ...(draft.cod ? { cod: true } : {}),
    ...(draft.allDay ? { is_24_7: true } : {}),
  };
}

/**
 * The pickup point picker of F17 §12.9 (list form; the map arrives with the F25 map component):
 * search by postal code or city, filter by type, open now, COD and 24/7, pick a point.
 */
export function PickupPointPicker({
  provider,
  defaultCountry = 'PL',
  selectedId,
  onSelect,
}: Props) {
  const t = useT();
  const { api, environmentId } = useEnvironment();
  const [draft, setDraft] = useState<Draft>({
    country: defaultCountry,
    place: '',
    type: ALL,
    openNow: false,
    cod: false,
    allDay: false,
  });
  const [search, setSearch] = useState<PickupSearch | null>(null);
  const { data, error, isFetching } = useQuery({
    ...pickupPointSearchQuery(api, environmentId, search ?? { provider, country: '' }),
    enabled: search !== null,
  });
  const patch = (next: Partial<Draft>) => {
    setDraft((previous) => ({ ...previous, ...next }));
  };
  const toggle = (key: 'openNow' | 'cod' | 'allDay', label: string) => (
    <label className="flex items-center gap-2 text-sm">
      <Switch
        checked={draft[key]}
        onCheckedChange={(checked) => {
          patch({ [key]: checked });
        }}
        aria-label={label}
      />
      <span>{label}</span>
    </label>
  );

  return (
    <div className="flex flex-col gap-3">
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.place.trim() !== '' && /^[a-z]{2}$/i.test(draft.country.trim())) {
            setSearch(toSearch(provider, draft));
          }
        }}
      >
        <label className="flex w-24 flex-col gap-1 text-sm">
          <span>{t(m.pickup.country)}</span>
          <Input
            value={draft.country}
            maxLength={2}
            onChange={(event) => {
              patch({ country: event.target.value });
            }}
          />
        </label>
        <label className="flex min-w-48 flex-1 flex-col gap-1 text-sm">
          <span>{t(m.pickup.place)}</span>
          <Input
            value={draft.place}
            maxLength={100}
            onChange={(event) => {
              patch({ place: event.target.value });
            }}
          />
        </label>
        <label className="flex w-44 flex-col gap-1 text-sm">
          <span>{t(m.pickup.type)}</span>
          <Select
            value={draft.type}
            onValueChange={(type) => {
              patch({ type });
            }}
            aria-label={t(m.pickup.type)}
            options={[
              { value: ALL, label: t(m.pickup.allTypes) },
              ...PICKUP_POINT_TYPES.map((type) => ({
                value: type,
                label: t(m.pickup.types[type]),
              })),
            ]}
          />
        </label>
        <Button type="submit" variant="primary" disabled={isFetching}>
          {t(m.pickup.search)}
        </Button>
      </form>
      <div className="flex flex-wrap gap-4">
        {toggle('openNow', t(m.pickup.openNow))}
        {toggle('cod', t(m.pickup.cod))}
        {toggle('allDay', t(m.pickup.allDay))}
      </div>
      {error ? (
        <p role="alert" className="text-bad-fg text-sm">
          {error.message}
        </p>
      ) : null}
      {search === null ? (
        <p className="text-muted-fg text-sm">{t(m.pickup.prompt)}</p>
      ) : data && data.points.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.pickup.empty)}</p>
      ) : (
        <ul className="divide-border flex flex-col divide-y" aria-label={t(m.pickup.section)}>
          {(data?.points ?? []).map((point) => (
            <li key={point.id} className="flex items-center justify-between gap-3 py-2 text-sm">
              <div className="flex flex-col">
                <span className="font-medium">
                  {point.name} <span className="text-muted-fg num">{point.external_id}</span>
                </span>
                <span className="text-muted-fg text-xs">
                  {[
                    point.address['street_address_1'],
                    point.address['postal_code'],
                    point.address['city'],
                  ]
                    .filter((part) => typeof part === 'string' && part !== '')
                    .join(', ')}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <StatusBadge tone="neutral">{t(m.pickup.types[point.type])}</StatusBadge>
                {point.is_24_7 ? <StatusBadge tone="info">{t(m.pickup.allDay)}</StatusBadge> : null}
                {point.distance_km === null ? null : (
                  <span className="num text-muted-fg">
                    {t(m.pickup.distance, { distance: point.distance_km.toFixed(1) })}
                  </span>
                )}
                {onSelect ? (
                  <Button
                    variant={selectedId === point.id ? 'primary' : 'secondary'}
                    onClick={() => {
                      onSelect(point);
                    }}
                  >
                    {t(selectedId === point.id ? m.pickup.selected : m.pickup.select)}
                  </Button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
