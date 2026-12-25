import type { LoyaltyMember, LoyaltyTier } from '@commerce/contracts';
import type { useT } from '../../../shared/i18n';
import { csvText, toCsv } from '../../../shared/csv';
import { loyaltyMessages } from './messages';

const m = loyaltyMessages;

/** §12.3 members as CSV: the columns of the list, names and emails when the list has them. */
export function membersCsv(
  members: readonly LoyaltyMember[],
  tiers: readonly LoyaltyTier[],
  t: ReturnType<typeof useT>,
): string {
  const names = new Map(tiers.map((tier) => [tier.id, tier.name]));
  return toCsv([
    [
      t(m.bulk.csv.customerId),
      t(m.bulk.csv.email),
      t(m.bulk.csv.firstName),
      t(m.bulk.csv.lastName),
      t(m.members.column.status),
      t(m.memberColumn.tier),
      t(m.members.column.available),
      t(m.members.column.pending),
      t(m.bulk.csv.debt),
      t(m.members.column.lifetime),
      t(m.bulk.csv.expiryPoints),
      t(m.bulk.csv.expiryDate),
      t(m.memberColumn.lastActivity),
      t(m.members.column.enrolled),
    ],
    ...members.map((member) => [
      member.customer_id,
      csvText(member.customer?.email ?? ''),
      csvText(member.customer?.first_name ?? ''),
      csvText(member.customer?.last_name ?? ''),
      t(m.overview.memberStatus[member.status]),
      csvText(member.tier_id === null ? '' : (names.get(member.tier_id) ?? member.tier_id)),
      String(member.balance_available),
      String(member.balance_pending),
      String(member.points_debt),
      String(member.lifetime_points_earned),
      String(member.next_expiry_points ?? ''),
      member.next_expiry_on ?? '',
      member.last_activity_at ?? '',
      member.enrolled_at,
    ]),
  ]);
}
