// Memberships and pins that hang off a category (F08.3 `product_category`, F08.4
// `category_product_pin`). The tree operations ask this file what a delete will remove and have it
// removed; F08.3 and F08.4 fill it in.

export type MembershipCounts = { additional: number; pins: number };

export async function countMemberships(
  _environmentId: string,
  _categoryIds: readonly string[],
): Promise<MembershipCounts> {
  return { additional: 0, pins: 0 };
}

export async function removeMemberships(
  _environmentId: string,
  _categoryIds: readonly string[],
): Promise<MembershipCounts> {
  return { additional: 0, pins: 0 };
}
