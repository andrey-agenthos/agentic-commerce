import type { Page } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.pages.seo;

/** The SEO dot of the pages list: red with errors, amber with other issues, green without. */
export function PageIssues({ issues }: { issues: NonNullable<Page['seo_issues']> | null }) {
  const t = useT();
  if (issues === null) return null;
  const count = issues.error + issues.warning + issues.info;
  const tone = issues.error > 0 ? 'bad' : issues.warning > 0 ? 'warn' : 'ok';
  return (
    <StatusBadge tone={count > 0 && tone === 'ok' ? 'info' : tone}>
      {count === 0 ? t(m.none) : t(m.count, { count })}
    </StatusBadge>
  );
}
