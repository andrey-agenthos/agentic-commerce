// F13 §8.10 the customer identity behind per-customer limits (BR-F13-19): the customer id when
// there is one, and the normalized email, so a guest's `jan.kowalski+x@gmail.com` and a later
// `jankowalski@gmail.com` are the same person.

const GMAIL = new Set(['gmail.com', 'googlemail.com']);

/** Lower-cased, trimmed, `+tag` removed; Gmail dots removed and `googlemail.com` folded. */
export function normalizeEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf('@');
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  let domain = trimmed.slice(at + 1);
  local = local.split('+')[0] ?? local;
  if (GMAIL.has(domain)) {
    local = local.replaceAll('.', '');
    domain = 'gmail.com';
  }
  return `${local}@${domain}`;
}

export type Identity = { customerId: string | null; email: string | null };

/** The identity of a context's customer, or null when it has neither an id nor an email. */
export function identityOf(
  customer: { id: string | null; email: string | null } | null,
): Identity | null {
  if (!customer) return null;
  const email = customer.email ? normalizeEmail(customer.email) : null;
  if (customer.id === null && email === null) return null;
  return { customerId: customer.id, email };
}
