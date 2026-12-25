import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { variantList } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { Select } from '../../../shared/ui';
import { returnMessages as m } from '../lib/return-messages';

/** BR-F18-51: the variant a customer gets instead, one of the same product. */
export function ExchangeVariantSelect({
  client,
  productId,
  value,
  onChange,
}: {
  client: ApiClientOptions & { environmentId: string };
  productId: string;
  value: string;
  onChange: (variantId: string) => void;
}) {
  const t = useT();
  const variants = useQuery(
    operationQueryOptions(client, variantList, { product: productId, first: 100 }),
  );
  return (
    <Select
      aria-label={t(m.lines.exchangeVariant)}
      value={value}
      placeholder={t(m.lines.exchangeVariantChoose)}
      onValueChange={onChange}
      options={(variants.data?.items ?? []).map((variant) => ({
        value: variant.id,
        label: variant.display_name,
      }))}
    />
  );
}
