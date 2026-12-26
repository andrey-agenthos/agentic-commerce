import type { GdprRequest } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { dataRequestMessages as m } from '../lib/messages';

export function RequestType({ type }: { type: GdprRequest['type'] }) {
  const t = useT();
  return <span>{t(m.types[type])}</span>;
}

/** The email, or after an erasure the first characters of its hash. */
export function RequestSubject({
  request,
}: {
  request: Pick<GdprRequest, 'subject_email' | 'subject_email_hash'>;
}) {
  const t = useT();
  if (request.subject_email !== null) return <span>{request.subject_email}</span>;
  return (
    <span className="text-muted-fg">
      {t(m.erased, { hash: request.subject_email_hash?.slice(0, 8) ?? '' })}
    </span>
  );
}
