import type { LayoutExpansion, ResolvedLayout } from '@commerce/contracts';
import type { LayoutTarget } from '@commerce/sdk-storefront';
import { previewTokenOf } from '@commerce/sdk-storefront/next';
import { cookies, draftMode } from 'next/headers';
import { getLayout } from './commerce';

export type PageLayout = { layout: ResolvedLayout | null; preview: boolean };

/** The layout of a page; in draft mode with the preview token from the draft route's cookie. */
export async function readPageLayout(
  target: LayoutTarget,
  expand: readonly LayoutExpansion[] = ['products', 'categories', 'assets'],
): Promise<PageLayout> {
  const preview = (await draftMode()).isEnabled;
  const previewToken = previewTokenOf(await cookies(), preview);
  const layout = await getLayout({
    target,
    expand,
    ...(previewToken === undefined ? {} : { previewToken }),
  });
  return { layout, preview };
}
