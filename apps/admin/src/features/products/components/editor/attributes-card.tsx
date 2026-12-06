import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { editorMessages as m } from '../../lib/editor-messages';

/**
 * Attributes (§12.3.3). The F06 attribute renderer is not in the dashboard yet, so the card
 * reports what is missing for the publish gate and nothing is editable here.
 */
export function AttributesCard({ missing }: { missing: number }) {
  const t = useT();
  return (
    <Card title={t(m.cards.attributes)}>
      <p className={missing > 0 ? 'text-warn-fg text-sm' : 'text-ok-fg text-sm'}>
        {t(missing > 0 ? m.attributes.missing : m.attributes.none, { count: missing })}
      </p>
      <p className="text-muted-fg text-xs">{t(m.attributes.body)}</p>
    </Card>
  );
}
