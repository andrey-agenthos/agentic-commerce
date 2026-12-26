import type { TaxExemption } from '@commerce/contracts';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { exemptionMessages as m } from '../lib/exemption-messages';
import { daysLeft, EXEMPTION_TONE } from '../lib/exemptions';

export function ExemptionStatus({ exemption }: { exemption: TaxExemption }) {
  const t = useT();
  return (
    <StatusBadge tone={EXEMPTION_TONE[exemption.status]}>
      {t(m.status[exemption.status])}
    </StatusBadge>
  );
}

/** From – until, and how soon it ends when that is near. */
export function Validity({ exemption }: { exemption: TaxExemption }) {
  const t = useT();
  const format = useFormat();
  const [today] = useState(() => new Date().toISOString().slice(0, 10));
  const left = daysLeft(exemption, today);
  const from = format.date(exemption.valid_from);
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span className="num">
        {exemption.valid_until === null
          ? t(m.from, { from })
          : t(m.range, { from, until: format.date(exemption.valid_until) })}
      </span>
      {left === null ? null : (
        <StatusBadge tone="warn">{t(m.expiresIn, { days: left })}</StatusBadge>
      )}
    </span>
  );
}
