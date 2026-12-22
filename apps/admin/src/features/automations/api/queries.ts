import { operationQueryOptions, type ApiClientOptions } from '@commerce/api-client';
import {
  journeyDraftGet,
  journeyGet,
  journeyList,
  journeyResultsList,
  journeyValidate,
  recipeList,
  templateList,
  voucherList,
} from '@commerce/contracts';
import { queryOptions } from '@tanstack/react-query';

export function automationsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, journeyList, { first: 100 }),
  );
}

/** Orders and revenue of the automations in the list (F19.20). */
export function automationResultsQuery(
  client: ApiClientOptions,
  environmentId: string,
  journeyIds: string[],
) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, journeyResultsList, {
      journey_ids: journeyIds,
    }),
  );
}

export function recipesQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, recipeList, {}));
}

export function automationQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, journeyGet, { id }));
}

export function draftQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, journeyDraftGet, { id }));
}

export function problemsQuery(client: ApiClientOptions, environmentId: string, id: string) {
  return queryOptions(operationQueryOptions({ ...client, environmentId }, journeyValidate, { id }));
}

/** The emails a step can send. */
export function emailsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, templateList, {
      first: 100,
      channel: 'email',
    }),
  );
}

/** Discounts that can hand out personal codes are picked from the active ones. */
export function discountsQuery(client: ApiClientOptions, environmentId: string) {
  return queryOptions(
    operationQueryOptions({ ...client, environmentId }, voucherList, { first: 100 }),
  );
}
