import { LayoutZone } from '@commerce/sdk-storefront/react';
import { definitions } from '../layouts/definitions';
import type { PageLayout } from '../lib/layout';
import { registry } from './registry';

/** One zone of a page template, rendered through <LayoutZone> with this storefront's registry. */
export function Zone(props: { page: PageLayout; template: string; zone: string }) {
  return (
    <LayoutZone
      layout={props.page.layout}
      zone={props.zone}
      registry={registry}
      definitions={definitions}
      template={props.template}
      preview={props.page.preview}
    />
  );
}
