import type { ApiClientOptions } from '@commerce/api-client';
import type { RecipeEmail } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useT } from '../../../shared/i18n';
import { discountsQuery, emailsQuery } from '../api/queries';
import { canvasMessages as c } from '../lib/canvas-messages';
import { recipeEmailNames } from '../lib/setup-messages';
import { NEW_DISCOUNT, NEW_EMAIL } from '../lib/setup-preview';
import type { CanvasNames } from '../lib/step-texts';

/** What the cards call the emails and discounts the steps point at. */
export function useCanvasNames(
  client: ApiClientOptions,
  environmentId: string,
  options: { discounts: boolean; percent: number | null },
): CanvasNames {
  const t = useT();
  const emails = useQuery(emailsQuery(client, environmentId));
  const discounts = useQuery({
    ...discountsQuery(client, environmentId),
    enabled: options.discounts,
  });
  return {
    email: (id) =>
      id.startsWith(NEW_EMAIL)
        ? t(recipeEmailNames[id.slice(NEW_EMAIL.length) as RecipeEmail])
        : emails.data?.items.find((item) => item.id === id)?.name,
    discount: (id) =>
      id === NEW_DISCOUNT && options.percent !== null
        ? t(c.newDiscountNamed, { percent: options.percent })
        : discounts.data?.items.find((item) => item.id === id)?.name,
  };
}
