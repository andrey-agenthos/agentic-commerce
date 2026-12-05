import type { MessageDescriptor } from '../../shared/i18n';
import { useT } from '../../shared/i18n';
import { PageHeader } from '../../shared/ui';

type PageHeadingProps = { title: MessageDescriptor };

/** The heading every page starts with; the module slices replace the placeholder pages around it. */
export function PageHeading({ title }: PageHeadingProps) {
  const t = useT();
  return <PageHeader title={t(title)} />;
}
