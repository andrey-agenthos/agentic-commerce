import { formatRate, invertRate, parseRate, divideRates } from '@commerce/contracts';

/** One rate a provider reports for a requested pair. */
export type ProviderRate = {
  base: string;
  quote: string;
  rate: string;
  effective_from: Date;
};

export interface RateProvider {
  readonly key: string;
  /** The base the provider publishes in: ECB quotes against EUR, NBP against PLN. */
  readonly published_base: string;
  fetch(pairs: readonly (readonly [string, string])[]): Promise<ProviderRate[]>;
}

export type FetchText = (url: string) => Promise<string>;

const defaultFetch: FetchText = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Rate provider answered ${String(response.status)}.`);
  return response.text();
};

/** The instant a wall-clock time has in an IANA zone (`2026-12-04` `16:00` Europe/Berlin). */
export function zonedInstant(date: string, time: string, timeZone: string): Date {
  const guess = new Date(`${date}T${time}:00Z`);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(guess);
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  const shown = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'));
  return new Date(guess.getTime() - (shown - guess.getTime()));
}

/**
 * Rates of requested pairs from what a provider publishes: `perPublished` is units of a currency
 * per one unit of the published base, `publishedPer` the published base per unit of a currency.
 */
function derivePairs(
  published: string,
  perPublished: ReadonlyMap<string, string>,
  publishedPer: ReadonlyMap<string, string>,
  pairs: readonly (readonly [string, string])[],
  effective_from: Date,
): ProviderRate[] {
  const out: ProviderRate[] = [];
  for (const [base, quote] of pairs) {
    let rate: string | undefined;
    if (base === published) rate = perPublished.get(quote);
    else if (quote === published) rate = publishedPer.get(base);
    else {
      const b = publishedPer.get(base);
      const q = publishedPer.get(quote);
      rate = b === undefined || q === undefined ? undefined : divideRates(b, q);
    }
    if (rate !== undefined && parseRate(rate) > 0n) {
      out.push({ base, quote, rate: formatRate(parseRate(rate)), effective_from });
    }
  }
  return out;
}

/** ECB euro foreign exchange reference rates, published about 16:00 CET on working days. */
export class EcbProvider implements RateProvider {
  readonly key = 'ecb';
  readonly published_base = 'EUR';
  constructor(
    private readonly get: FetchText = defaultFetch,
    private readonly url = 'https://www.ecb.europa.eu/stats/eurofxref/eurofxref-daily.xml',
  ) {}

  async fetch(pairs: readonly (readonly [string, string])[]): Promise<ProviderRate[]> {
    const xml = await this.get(this.url);
    const date = /<Cube\s+time=['"](\d{4}-\d{2}-\d{2})['"]/.exec(xml)?.[1];
    if (!date) throw new Error('The ECB answer has no reference date.');
    const perBase = new Map<string, string>();
    for (const match of xml.matchAll(
      /<Cube\s+currency=['"]([A-Z]{3})['"]\s+rate=['"]([\d.]+)['"]/g,
    )) {
      perBase.set(match[1] as string, match[2] as string);
    }
    const publishedPer = new Map([...perBase].map(([code, value]) => [code, invertRate(value)]));
    return derivePairs(
      'EUR',
      perBase,
      publishedPer,
      pairs,
      zonedInstant(date, '16:00', 'Europe/Berlin'),
    );
  }
}

/** NBP table A: mean rates in PLN, published on working days around noon. */
export class NbpProvider implements RateProvider {
  readonly key = 'nbp';
  readonly published_base = 'PLN';
  constructor(
    private readonly get: FetchText = defaultFetch,
    private readonly url = 'https://api.nbp.pl/api/exchangerates/tables/A/?format=json',
  ) {}

  async fetch(pairs: readonly (readonly [string, string])[]): Promise<ProviderRate[]> {
    const body = JSON.parse(await this.get(this.url)) as {
      effectiveDate: string;
      rates: { code: string; mid: number }[];
    }[];
    const table = body[0];
    if (!table) throw new Error('The NBP answer has no table.');
    const publishedPer = new Map(table.rates.map(({ code, mid }) => [code, String(mid)]));
    const perPublished = new Map(
      table.rates.map(({ code, mid }) => [code, invertRate(String(mid))]),
    );
    return derivePairs(
      'PLN',
      perPublished,
      publishedPer,
      pairs,
      zonedInstant(table.effectiveDate, '12:00', 'Europe/Warsaw'),
    );
  }
}

export class RateProviders {
  private readonly providers = new Map<string, RateProvider>();
  constructor(providers: readonly RateProvider[] = [new EcbProvider(), new NbpProvider()]) {
    for (const provider of providers) this.providers.set(provider.key, provider);
  }
  get(key: string): RateProvider | undefined {
    return this.providers.get(key);
  }
}
