import type { ProductListChannel } from './types';

export type { ProductListChannel };

/** `1234.5` formatted as money in `currency`; the decimal string stays exact up to a double. */
export function formatMoney(locale: string, currency: string, amount: string): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(Number(amount));
}

/** The channel entry of a list row for the selected channel, else the first listed. */
export function channelEntry(
  channels: readonly ProductListChannel[],
  channel: string | undefined,
): ProductListChannel | undefined {
  return channel ? channels.find((item) => item.channel === channel) : channels[0];
}

/** Whole days from `now` to `iso`, never negative. */
export function daysUntil(iso: string, now: number): number {
  return Math.max(0, Math.ceil((Date.parse(iso) - now) / 86_400_000));
}
