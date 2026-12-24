import type { ApiClientOptions } from '@commerce/api-client';
import { X } from 'lucide-react';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { CurrencySelect } from '../../../shared/inputs';
import { Button } from '../../../shared/ui';
import { exchangeRateMessages } from '../lib/messages';

const m = exchangeRateMessages.settings;
/** The API accepts this many pairs. */
const MAX_PAIRS = 50;

type Pair = [string, string];

export const pairLabel = (base: string, quote: string) => [base, quote].join('/');

type PairsFieldProps = {
  client: ApiClientOptions;
  pairs: readonly Pair[];
  onChange: (pairs: Pair[]) => void;
  disabled: boolean;
};

/** The currency pairs to fetch: a chip per pair, and two currency lists to add one. */
export function PairsField({ client, pairs, onChange, disabled }: PairsFieldProps) {
  const t = useT();
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const known = pairs.some(([base, quote]) => base === from && quote === to);
  const ready = from !== '' && to !== '' && from !== to && !known && pairs.length < MAX_PAIRS;
  return (
    <div role="group" aria-label={t(m.pairs)} className="flex flex-col gap-3">
      <div className="flex flex-col gap-0.5">
        <span className="text-sm font-medium">{t(m.pairs)}</span>
        <span className="text-muted-fg text-xs leading-relaxed">
          {t(m.pairsHelp, { example: pairLabel('EUR', 'PLN') })}
        </span>
      </div>
      {pairs.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.noPairs)}</p>
      ) : (
        <ul className="flex flex-wrap gap-1.5">
          {pairs.map(([base, quote]) => (
            <li
              key={pairLabel(base, quote)}
              className="bg-subtle num flex h-7 items-center gap-1 rounded-md pr-1 pl-2.5 text-xs"
            >
              {pairLabel(base, quote)}
              {disabled ? null : (
                <Button
                  variant="ghost"
                  size="icon"
                  className="size-5"
                  aria-label={t(m.removePair, { pair: pairLabel(base, quote) })}
                  onClick={() => {
                    onChange(pairs.filter(([b, q]) => b !== base || q !== quote));
                  }}
                >
                  <X aria-hidden="true" className="size-3" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {disabled ? null : (
        <div className="grid items-end gap-3 sm:grid-cols-[1fr_1fr_auto]">
          <div className="flex flex-col gap-1.5">
            <label htmlFor="xr-pair-from" className="text-xs font-medium">
              {t(m.pairFrom)}
            </label>
            <CurrencySelect
              id="xr-pair-from"
              api={client}
              label={t(m.pairFrom)}
              value={from}
              onChange={setFrom}
            />
          </div>
          <div className="flex flex-col gap-1.5">
            <label htmlFor="xr-pair-to" className="text-xs font-medium">
              {t(m.pairTo)}
            </label>
            <CurrencySelect
              id="xr-pair-to"
              api={client}
              label={t(m.pairTo)}
              value={to}
              onChange={setTo}
            />
          </div>
          <Button
            disabled={!ready}
            onClick={() => {
              onChange([...pairs, [from, to]]);
              setTo('');
            }}
          >
            {t(m.addPair)}
          </Button>
        </div>
      )}
    </div>
  );
}
