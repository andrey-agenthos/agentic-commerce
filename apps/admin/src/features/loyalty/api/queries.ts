import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  loyaltyEarnRuleList,
  loyaltyLedgerList,
  loyaltyMemberList,
  loyaltyProgramGet,
  loyaltyRedemptionList,
  loyaltyRewardList,
  loyaltyTierList,
  referralList,
  referralProgramGet,
  type REFERRAL_STATUS_VALUES,
  type ReferralProgram,
  type LOYALTY_MEMBER_STATUS_VALUES,
  type LoyaltyProgram,
} from '@commerce/contracts';
import { infiniteQueryOptions, queryOptions } from '@tanstack/react-query';

/** The loyalty program of the environment, or null before one is created (F20 §12.1). */
export function loyaltyProgramQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyProgramGet.name, environmentId] as const,
    queryFn: async ({ signal }): Promise<LoyaltyProgram | null> => {
      try {
        return await callOperation({ ...client, environmentId }, loyaltyProgramGet, {}, { signal });
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

export type LoyaltyMemberStatus = (typeof LOYALTY_MEMBER_STATUS_VALUES)[number];

export function loyaltyMembersQuery(
  client: ApiClientOptions,
  environmentId: string,
  status: LoyaltyMemberStatus | null,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [loyaltyMemberList.name, environmentId, status] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyMemberList,
        {
          first: 50,
          ...(pageParam === undefined ? {} : { after: pageParam }),
          ...(status === null ? {} : { status }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

export function loyaltyLedgerQuery(
  client: ApiClientOptions,
  environmentId: string,
  memberId: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [loyaltyLedgerList.name, environmentId, memberId] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyLedgerList,
        {
          first: 50,
          member_id: memberId,
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** All earn rules of the program by priority (F20 §12.5); programs have a handful. */
export function loyaltyEarnRulesQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyEarnRuleList.name, environmentId] as const,
    queryFn: async ({ signal }) => {
      const page = await callOperation(
        { ...client, environmentId },
        loyaltyEarnRuleList,
        { first: 100 },
        { signal },
      );
      return page.items;
    },
  });
}

/** The active tier ladder by rank with member counts (F20 §12.6); at most 20 tiers. */
export function loyaltyTiersQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyTierList.name, environmentId] as const,
    queryFn: async ({ signal }) => {
      const page = await callOperation(
        { ...client, environmentId },
        loyaltyTierList,
        { first: 100 },
        { signal },
      );
      return page.items;
    },
  });
}

/** The rewards catalog (F20 §12.7); a catalog has tens of rewards. */
export function loyaltyRewardsQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyRewardList.name, environmentId] as const,
    queryFn: async ({ signal }) => {
      const page = await callOperation(
        { ...client, environmentId },
        loyaltyRewardList,
        { first: 100 },
        { signal },
      );
      return page.items;
    },
  });
}

/** The latest redemptions (F20 §12.7), newest first. */
export function loyaltyRedemptionsQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyRedemptionList.name, environmentId] as const,
    queryFn: async ({ signal }) => {
      const page = await callOperation(
        { ...client, environmentId },
        loyaltyRedemptionList,
        { first: 50 },
        { signal },
      );
      return page.items;
    },
  });
}

/** The referral program, or null before one is created (F20 §12). */
export function referralProgramQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [referralProgramGet.name, environmentId] as const,
    queryFn: async ({ signal }): Promise<ReferralProgram | null> => {
      try {
        return await callOperation(
          { ...client, environmentId },
          referralProgramGet,
          {},
          { signal },
        );
      } catch (error) {
        if (error instanceof ApiRequestError && error.status === 404) return null;
        throw error;
      }
    },
  });
}

/** The latest referrals, or only those held for review. */
export function referralsQuery(
  client: ApiClientOptions,
  environmentId: string,
  status: (typeof REFERRAL_STATUS_VALUES)[number] | null,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [referralList.name, environmentId, status] as const,
    queryFn: async ({ signal }) => {
      const page = await callOperation(
        { ...client, environmentId },
        referralList,
        { first: 50, ...(status === null ? {} : { status }) },
        { signal },
      );
      return page.items;
    },
  });
}
