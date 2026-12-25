import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  loyaltyEarnRuleList,
  type LOYALTY_LEDGER_ENTRY_TYPE_VALUES,
  loyaltyLedgerList,
  loyaltyLotList,
  loyaltyMemberGet,
  loyaltyMemberList,
  loyaltyMemberTierHistory,
  loyaltyProgramGet,
  loyaltyReportBreakdown,
  loyaltyReportLiability,
  loyaltyProgramSimulate,
  loyaltyReportOverview,
  loyaltyReportRules,
  loyaltyReportTierDistribution,
  loyaltyRedemptionList,
  loyaltyRewardList,
  loyaltyTierList,
  referralCodeList,
  referralList,
  referralProgramGet,
  type REFERRAL_SOURCE_VALUES,
  type REFERRAL_STATUS_VALUES,
  type ReferralProgram,
  type LOYALTY_MEMBER_STATUS_VALUES,
  type LoyaltyMember,
  type LoyaltyProgram,
  type LOYALTY_LIABILITY_GROUP_VALUES,
  type LOYALTY_OVERVIEW_PERIOD_VALUES,
  type LOYALTY_REPORT_GRANULARITY_VALUES,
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

/** The §12.3 member filters and sort, as the members tab keeps them in the URL. */
export type MemberFilters = {
  status?: LoyaltyMemberStatus | undefined;
  tier?: string | undefined;
  q?: string | undefined;
  min?: number | undefined;
  max?: number | undefined;
  expiring?: number | undefined;
  debt?: boolean | undefined;
  enrolledFrom?: string | undefined;
  enrolledTo?: string | undefined;
  activeFrom?: string | undefined;
  activeTo?: string | undefined;
  sort?: MemberSort | undefined;
};
export const MEMBER_SORTS = ['newest', 'balance', 'lifetime', 'activity', 'enrolled'] as const;
export type MemberSort = (typeof MEMBER_SORTS)[number];
const SORT_KEYS: Record<MemberSort, { field: string; direction: 'asc' | 'desc' }> = {
  newest: { field: 'created_at', direction: 'desc' },
  balance: { field: 'balance_available', direction: 'desc' },
  lifetime: { field: 'lifetime_points_earned', direction: 'desc' },
  activity: { field: 'last_activity_at', direction: 'desc' },
  enrolled: { field: 'enrolled_at', direction: 'asc' },
};

function memberListInput(filters: MemberFilters) {
  const sort = SORT_KEYS[filters.sort ?? 'newest'];
  return {
    ...(filters.status === undefined ? {} : { status: filters.status }),
    ...(filters.tier === undefined ? {} : { tier_id: filters.tier }),
    ...(filters.q === undefined || filters.q.trim() === '' ? {} : { search: filters.q.trim() }),
    ...(filters.min === undefined ? {} : { balance_min: filters.min }),
    ...(filters.max === undefined ? {} : { balance_max: filters.max }),
    ...(filters.expiring === undefined ? {} : { expiring_within_days: filters.expiring }),
    ...(filters.debt === undefined ? {} : { has_debt: filters.debt }),
    ...(filters.enrolledFrom === undefined ? {} : { enrolled_from: filters.enrolledFrom }),
    ...(filters.enrolledTo === undefined ? {} : { enrolled_to: filters.enrolledTo }),
    ...(filters.activeFrom === undefined ? {} : { last_activity_from: filters.activeFrom }),
    ...(filters.activeTo === undefined ? {} : { last_activity_to: filters.activeTo }),
    // A GET query carries the sort as JSON text (F04 §9.3.3).
    ...(filters.sort === undefined || filters.sort === 'newest'
      ? {}
      : { sort: JSON.stringify([sort]) }),
  };
}

export function loyaltyMembersQuery(
  client: ApiClientOptions,
  environmentId: string,
  filters: MemberFilters,
) {
  const input = memberListInput(filters);
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [loyaltyMemberList.name, environmentId, input] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyMemberList,
        { first: 50, ...input, ...(pageParam === undefined ? {} : { after: pageParam }) },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** One member by id (§12.4). */
export function loyaltyMemberQuery(client: ApiClientOptions, environmentId: string, id: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyMemberGet.name, environmentId, id] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, loyaltyMemberGet, { id }, { signal }),
  });
}

export type LedgerEntryType = (typeof LOYALTY_LEDGER_ENTRY_TYPE_VALUES)[number];

export function loyaltyLedgerQuery(
  client: ApiClientOptions,
  environmentId: string,
  memberId: string,
  entryType: LedgerEntryType | null = null,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [loyaltyLedgerList.name, environmentId, memberId, entryType] as const,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyLedgerList,
        {
          first: 50,
          member_id: memberId,
          ...(entryType === null ? {} : { entry_type: entryType }),
          ...(pageParam === undefined ? {} : { after: pageParam }),
        },
        { signal },
      ),
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** The points lots of a member in FIFO order (§12.4 "Lots"). */
export function loyaltyLotsQuery(
  client: ApiClientOptions,
  environmentId: string,
  memberId: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyLotList.name, environmentId, memberId] as const,
    queryFn: async ({ signal }) =>
      (
        await callOperation(
          { ...client, environmentId },
          loyaltyLotList,
          { member_id: memberId },
          { signal },
        )
      ).items,
  });
}

/** The tier timeline of a member, newest first (§5.4). */
export function loyaltyTierHistoryQuery(
  client: ApiClientOptions,
  environmentId: string,
  memberId: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyMemberTierHistory.name, environmentId, memberId] as const,
    queryFn: async ({ signal }) =>
      (
        await callOperation(
          { ...client, environmentId },
          loyaltyMemberTierHistory,
          { member_id: memberId, first: 50 },
          { signal },
        )
      ).items,
  });
}

/** The latest redemptions of a member (§12.4). */
export function loyaltyMemberRedemptionsQuery(
  client: ApiClientOptions,
  environmentId: string,
  memberId: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyRedemptionList.name, environmentId, 'member', memberId] as const,
    queryFn: async ({ signal }) =>
      (
        await callOperation(
          { ...client, environmentId },
          loyaltyRedemptionList,
          { member_id: memberId, first: 50 },
          { signal },
        )
      ).items,
  });
}

/** A customer's referral codes and referrals on both sides (§12.4 "Referrals"). */
export function memberReferralsQuery(
  client: ApiClientOptions,
  environmentId: string,
  customerId: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [referralList.name, environmentId, 'customer', customerId] as const,
    queryFn: async ({ signal }) => {
      const scoped = { ...client, environmentId };
      const [codes, referred, referredBy] = await Promise.all([
        callOperation(scoped, referralCodeList, { customer_id: customerId, first: 20 }, { signal }),
        callOperation(
          scoped,
          referralList,
          { referrer_customer_id: customerId, first: 50 },
          { signal },
        ),
        callOperation(
          scoped,
          referralList,
          { referee_customer_id: customerId, first: 5 },
          { signal },
        ),
      ]);
      return { codes: codes.items, referred: referred.items, referredBy: referredBy.items };
    },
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

export type ReferralFilters = {
  status?: (typeof REFERRAL_STATUS_VALUES)[number] | undefined;
  source?: (typeof REFERRAL_SOURCE_VALUES)[number] | undefined;
  minScore?: number | undefined;
  /** First and last day, inclusive. */
  from?: string | undefined;
  to?: string | undefined;
  riskiestFirst?: true | undefined;
};

/** The start of a day in the browser's time zone, `shift` days later. */
function dayStart(day: string, shift = 0): string {
  const [year = 0, month = 1, date = 1] = day.split('-').map(Number);
  return new Date(year, month - 1, date + shift).toISOString();
}

/** Referrals by the §12.9 filters, newest or riskiest first. */
export function referralsQuery(
  client: ApiClientOptions,
  environmentId: string,
  filters: ReferralFilters,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [referralList.name, environmentId, 'list', filters] as const,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        referralList,
        {
          first: 50,
          ...(pageParam === null ? {} : { after: pageParam }),
          ...(filters.status === undefined ? {} : { status: filters.status }),
          ...(filters.source === undefined ? {} : { source: filters.source }),
          ...(filters.minScore === undefined ? {} : { min_fraud_score: filters.minScore }),
          ...(filters.from === undefined ? {} : { created_from: dayStart(filters.from) }),
          ...(filters.to === undefined ? {} : { created_to: dayStart(filters.to, 1) }),
          ...(filters.riskiestFirst
            ? { sort: JSON.stringify([{ field: 'fraud_score', direction: 'desc' }]) }
            : {}),
        },
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

/** Referral codes, newest first, by a part of the code. */
export function referralCodesQuery(
  client: ApiClientOptions,
  environmentId: string,
  search: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return infiniteQueryOptions({
    queryKey: [referralCodeList.name, environmentId, search] as const,
    queryFn: ({ pageParam, signal }) =>
      callOperation(
        { ...client, environmentId },
        referralCodeList,
        {
          first: 50,
          ...(pageParam === null ? {} : { after: pageParam }),
          ...(search === '' ? {} : { search }),
        },
        { signal },
      ),
    initialPageParam: null as string | null,
    getNextPageParam: (last) =>
      last.page_info.has_next_page ? (last.page_info.end_cursor ?? undefined) : undefined,
  });
}

export type LoyaltyOverviewPeriod = (typeof LOYALTY_OVERVIEW_PERIOD_VALUES)[number];
export type LoyaltyLiabilityGroup = (typeof LOYALTY_LIABILITY_GROUP_VALUES)[number];
export type LoyaltyGranularity = (typeof LOYALTY_REPORT_GRANULARITY_VALUES)[number];

/** §12.2 KPIs, alerts and top lists of a period. */
export function loyaltyOverviewQuery(
  client: ApiClientOptions,
  environmentId: string,
  period: LoyaltyOverviewPeriod,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyReportOverview.name, environmentId, period] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, loyaltyReportOverview, { period }, { signal }),
  });
}

/** §12.10 liability at the end of a UTC day (today when `asOf` is empty). */
export function loyaltyLiabilityQuery(
  client: ApiClientOptions,
  environmentId: string,
  asOf: string,
  groupBy: LoyaltyLiabilityGroup,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyReportLiability.name, environmentId, asOf, groupBy] as const,
    queryFn: ({ signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyReportLiability,
        { group_by: groupBy, ...(asOf === '' ? {} : { as_of: asOf }) },
        { signal },
      ),
  });
}

/** §12.10 points flow between two UTC days. */
export function loyaltyBreakdownQuery(
  client: ApiClientOptions,
  environmentId: string,
  from: string,
  to: string,
  granularity: LoyaltyGranularity,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyReportBreakdown.name, environmentId, from, to, granularity] as const,
    queryFn: ({ signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyReportBreakdown,
        { from, to, granularity },
        { signal },
      ),
  });
}

/** §12.10 points issued and revenue influenced per earn rule. */
export function loyaltyRuleReportQuery(
  client: ApiClientOptions,
  environmentId: string,
  from: string,
  to: string,
) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyReportRules.name, environmentId, from, to] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, loyaltyReportRules, { from, to }, { signal }),
  });
}

/** §12.1 step 5: what the saved program would cost over the last 90 days. */
export function loyaltyCostEstimateQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyProgramSimulate.name, environmentId] as const,
    queryFn: ({ signal }) =>
      callOperation(
        { ...client, environmentId },
        loyaltyProgramSimulate,
        { sample: { last_n_days: 90 } },
        { signal },
      ),
  });
}

export const MEMBER_EXPORT_MAX = 5000;

/** Every member of the filters for the CSV, page by page, at most `MEMBER_EXPORT_MAX`. */
export async function loadMembersForExport(
  client: ApiClientOptions,
  environmentId: string,
  filters: MemberFilters,
): Promise<{ members: LoyaltyMember[]; capped: boolean }> {
  const members: LoyaltyMember[] = [];
  let after: string | undefined;
  do {
    const page = await callOperation({ ...client, environmentId }, loyaltyMemberList, {
      ...memberListInput(filters),
      first: 100,
      ...(after === undefined ? {} : { after }),
    });
    members.push(...page.items);
    after = page.page_info.has_next_page ? (page.page_info.end_cursor ?? undefined) : undefined;
  } while (after !== undefined && members.length < MEMBER_EXPORT_MAX);
  return { members: members.slice(0, MEMBER_EXPORT_MAX), capped: after !== undefined };
}

/** Members per tier today and the tier movements (§12.2, §12.10). */
export function loyaltyTierDistributionQuery(client: ApiClientOptions, environmentId: string) {
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  return queryOptions({
    queryKey: [loyaltyReportTierDistribution.name, environmentId] as const,
    queryFn: ({ signal }) =>
      callOperation({ ...client, environmentId }, loyaltyReportTierDistribution, {}, { signal }),
  });
}
