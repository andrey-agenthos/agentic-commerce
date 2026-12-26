import { ApiRequestError } from '@commerce/api-client';
import type { Translate } from '../../../shared/i18n';
import { apiMessage } from './api-message';
import { transferMessages as m } from './transfer-messages';

type ShortLine = { sku?: unknown; requested?: unknown; available?: unknown };

/** The message of a refused transfer call; short stock names the SKUs (AC-F10-21). */
export function transferProblem(t: Translate, error: unknown, fallback: string): string {
  const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
  const lines = first?.code === 'TRANSFER_INSUFFICIENT_STOCK' ? first.details?.['lines'] : null;
  if (!Array.isArray(lines)) return apiMessage(error, fallback);
  return t(m.form.shortSkus, {
    items: (lines as ShortLine[])
      .map((line) =>
        t(m.form.shortItem, {
          sku: typeof line.sku === 'string' ? line.sku : '',
          available: Number(line.available),
          requested: Number(line.requested),
        }),
      )
      .join(', '),
  });
}
