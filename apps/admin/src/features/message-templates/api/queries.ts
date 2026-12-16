import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import { templateGet, templateList, templateVersions } from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export const TEMPLATE_TABS = [
  'email',
  'sms',
  'push',
  'in_app',
  'whatsapp',
  'viber',
  'webhook',
  'layouts',
] as const;
export type TemplateTab = (typeof TEMPLATE_TABS)[number];

/** The templates of one list tab: a channel's messages, or the email layouts and snippets. */
export function templatesQuery(client: ApiClientOptions, environmentId: string, tab: TemplateTab) {
  const filter =
    tab === 'layouts'
      ? { channel: 'email' as const, status: 'all' as const }
      : { channel: tab, kind: 'message' as const, status: 'all' as const };
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, templateList, { first: 100, ...filter }),
  );
}

export function templateQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, templateGet, { id }));
}

export function templateVersionsQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, templateVersions, { id, first: 50 }),
  );
}
