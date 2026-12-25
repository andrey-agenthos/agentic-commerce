import type { LoyaltyMember } from '@commerce/contracts';

/** Name and email of a member's customer; the id when they are hidden from this user. */
export function customerLabel(member: LoyaltyMember): string {
  if (member.customer === null) return member.customer_id;
  const name = [member.customer.first_name, member.customer.last_name].filter(Boolean).join(' ');
  return name === '' ? member.customer.email : `${name} · ${member.customer.email}`;
}
