/** Result of a GTIN check: the barcode is valid, or the check digit it should have. */
export type GtinCheck = { valid: true } | { valid: false; expected: number };

/** GTIN-8/12/13/14 check digit (GS1 mod 10); null when the text is not a barcode length. */
export function checkGtin(value: string): GtinCheck | null {
  const digits = value.trim();
  if (!/^\d+$/.test(digits) || ![8, 12, 13, 14].includes(digits.length)) return null;
  const body = digits.slice(0, -1);
  const sum = body
    .split('')
    .reverse()
    .reduce((total, char, index) => total + Number(char) * (index % 2 === 0 ? 3 : 1), 0);
  const expected = (10 - (sum % 10)) % 10;
  return Number(digits.at(-1)) === expected ? { valid: true } : { valid: false, expected };
}
