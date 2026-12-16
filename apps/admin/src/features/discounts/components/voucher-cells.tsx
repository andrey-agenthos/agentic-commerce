import { useT } from '../../../shared/i18n';
import { voucherMessages as m } from '../lib/voucher-messages';

type Labels = Record<string, typeof m.title>;

/** A voucher's type or source by name, not by code. */
export function VoucherLabelCell({ value, kind }: { value: string; kind: 'type' | 'source' }) {
  const t = useT();
  const label = ((kind === 'type' ? m.types : m.sources) as Labels)[value];
  return <span>{label ? t(label) : value}</span>;
}

/** The single shared code, or "1 204 codes" for a unique-code voucher (F13 §12.3). */
export function VoucherCodeCell({ code, count }: { code: string | null; count: number }) {
  const t = useT();
  return code !== null ? (
    <span className="num">{code}</span>
  ) : (
    <span className="text-muted-fg num">{t(m.codeCount, { count })}</span>
  );
}

/** `used / limit` (F13 §12.3 Usage column). */
export function VoucherUsageCell({ used, limit }: { used: number; limit: number | null }) {
  const t = useT();
  return (
    <span className="num">
      {limit === null ? String(used) : t(m.codes.uses, { used: String(used), max: String(limit) })}
    </span>
  );
}
