import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import { variantSetMedia, type Product, type Variant } from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { useReadOnly } from '../../../../shared/access';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { Button, Checkbox } from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';
import { variantMessages as v } from '../../lib/variant-messages';

type VariantMediaCardProps = {
  client: ApiClientOptions;
  product: Product;
  variant: Variant;
  onSaved: (variant: Variant) => void;
};

/** Which product media belong to this variant (`variant.set_media`); none chosen means the gallery. */
export function VariantMediaCard({ client, product, variant, onSaved }: VariantMediaCardProps) {
  const t = useT();
  const readOnly = useReadOnly();
  const [chosen, setChosen] = useState<readonly string[]>(variant.media);
  const media = [...product.media].sort((a, b) => a.sort_order - b.sort_order);
  const save = useMutation({
    mutationFn: () =>
      callOperation(client, variantSetMedia, { id: variant.id, product_media_ids: [...chosen] }),
    onSuccess: onSaved,
  });
  return (
    <Card title={t(v.page.mediaCard)}>
      <p className="text-muted-fg text-xs">{t(v.page.mediaHint)}</p>
      {media.length === 0 ? <p className="text-sm">{t(v.page.mediaEmpty)}</p> : null}
      <ul className="flex flex-col gap-1">
        {media.map((item) => (
          <li key={item.id}>
            <label className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={chosen.includes(item.id)}
                disabled={readOnly}
                onCheckedChange={(checked) => {
                  setChosen(
                    checked ? [...chosen, item.id] : chosen.filter((entry) => entry !== item.id),
                  );
                }}
              />
              {item.alt ?? item.asset}
              <span className="text-muted-fg text-xs">{t(m.media.roles[item.role])}</span>
            </label>
          </li>
        ))}
      </ul>
      {readOnly ? null : (
        <div className="flex items-center gap-3">
          <Button
            type="button"
            disabled={save.isPending}
            onClick={() => {
              save.mutate();
            }}
          >
            {t(v.page.saveMedia)}
          </Button>
          {save.isSuccess ? (
            <span role="status" className="text-ok-fg text-xs">
              {t(v.page.mediaSaved)}
            </span>
          ) : null}
          {save.isError ? (
            <span role="alert" className="text-bad-fg text-xs">
              {save.error instanceof ApiRequestError ? save.error.message : t(v.page.failed)}
            </span>
          ) : null}
        </div>
      )}
    </Card>
  );
}
