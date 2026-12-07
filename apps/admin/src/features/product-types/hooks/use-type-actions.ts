import type { ApiClientOptions } from '@commerce/api-client';
import type { ProductType } from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { errorText } from '../../attributes';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { useToast } from '../../../shared/ui';
import { productTypeQuery } from '../api/queries';
import { productTypesMessages as m } from '../lib/messages';

/** A ProductType, not an ImpactReport (the action outputs are either). */
export function isProductType(value: unknown): value is ProductType {
  return typeof value === 'object' && value !== null && 'product_attributes' in value;
}

/**
 * Runs one assignment action of the type editor (F06 §12.6–12.8): the action saves at once (no
 * sticky save bar), the new type replaces the cached one and becomes the base of the next General
 * save (`adopt`), and a toast says what happened or why it failed.
 */
export function useTypeActions({
  client,
  environmentId,
  typeId,
  onType,
}: {
  client: ApiClientOptions;
  environmentId: string;
  typeId: string;
  onType: (type: ProductType) => void;
}) {
  const t = useT();
  const toast = useToast();
  const queryClient = useQueryClient();
  const [busy, setBusy] = useState(false);

  /** Resolves with the result, or `undefined` after a failure (already toasted). */
  const run = async <T>(
    call: () => Promise<T>,
    message?: MessageDescriptor,
    values?: Record<string, string | number>,
  ): Promise<T | undefined> => {
    setBusy(true);
    try {
      const result = await call();
      if (isProductType(result) && result.id === typeId) {
        queryClient.setQueryData(productTypeQuery(client, environmentId, typeId).queryKey, result);
        onType(result);
        void queryClient.invalidateQueries({ queryKey: ['product_type.list'] });
      }
      if (message) toast.show({ message: t(message, values) });
      return result;
    } catch (error) {
      toast.show({ message: errorText(error, t(m.errors.actionFailed)) });
      return undefined;
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}
