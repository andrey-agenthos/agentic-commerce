import { db, schema, sql } from '@commerce/db';

// F13 side of F20 referrals (BR-F20-68, §9.4 `referral.reject`): the two facts about voucher codes
// that referrals need.

/** Whether a voucher code (any voucher, any state) reads like `code`. */
export async function voucherCodeExists(code: string): Promise<boolean> {
  const [row] = await db
    .select({ id: schema.voucherCode.id })
    .from(schema.voucherCode)
    .where(sql`${schema.voucherCode.code} = ${code.trim()}::citext`)
    .limit(1);
  return row !== undefined;
}

/** Whether the code (raw id) still works and was never used or reserved by an order. */
export async function voucherCodeUnused(id: string): Promise<boolean> {
  const found = await db.execute(sql`
    select 1 from voucher_code c
     where c.id = ${id} and c.is_active and c.use_count = 0
       and not exists (select 1 from voucher_redemption r where r.voucher_code_id = c.id)`);
  return found.rows.length > 0;
}
