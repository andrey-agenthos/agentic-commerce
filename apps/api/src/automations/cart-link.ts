/** BR-F19-170: the cart link carries the code the email shows, and only that one (03 C-02). */
export function withVoucher(url: unknown, code: string): unknown {
  if (typeof url !== 'string' || !URL.canParse(url)) return url;
  const link = new URL(url);
  link.searchParams.set('voucher', code);
  return link.toString();
}
