import type { MessageDescriptor } from '../../shared/i18n';
import { useT } from '../../shared/i18n';

type PageHeadingProps = { title: MessageDescriptor };

/** The heading every page starts with; the module slices replace the placeholder pages around it. */
export function PageHeading({ title }: PageHeadingProps) {
  const t = useT();
  return (
    <div className="p-6">
      <h1 className="text-xl font-semibold">{t(title)}</h1>
    </div>
  );
}
