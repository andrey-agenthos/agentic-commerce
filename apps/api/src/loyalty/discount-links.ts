import { and, db, eq, schema } from '@commerce/db';

// F20 side of the F13 `DiscountCustomers.loyaltyTierOf` port: the tier a customer's promotion
// eligibility reads (`eligible_loyalty_tier_ids`, BR-F20-46 free shipping per tier).

/** The tier (raw id) of the customer's active membership in an active program, else null. */
export async function loyaltyTierOfCustomer(customerId: string): Promise<string | null> {
  const member = schema.loyaltyMember;
  const program = schema.loyaltyProgram;
  const [row] = await db
    .select({ tier_id: member.tier_id })
    .from(member)
    .innerJoin(program, eq(program.id, member.program_id))
    .where(
      and(
        eq(member.customer_id, customerId),
        eq(member.status, 'active'),
        eq(program.status, 'active'),
      ),
    )
    .limit(1);
  return row?.tier_id ?? null;
}
