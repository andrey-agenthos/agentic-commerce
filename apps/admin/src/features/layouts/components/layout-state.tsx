import type { StorefrontLayoutSummary } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { StatusBadge } from '../../../shared/ui';
import { layoutsMessages as m } from '../lib/messages';

const TONE = { draft: 'neutral', published: 'ok', changed: 'info' } as const;

/** The computed state of a layout (§7.1), and whether it needs attention. */
export function LayoutState({
  layout,
}: {
  layout: Pick<StorefrontLayoutSummary, 'state' | 'attention_state'>;
}) {
  const t = useT();
  return (
    <span className="flex flex-wrap gap-1.5">
      {layout.attention_state === 'needs_attention' ? (
        <StatusBadge tone="warn">{t(m.states.attention)}</StatusBadge>
      ) : null}
      <StatusBadge tone={TONE[layout.state]}>{t(m.states[layout.state])}</StatusBadge>
    </span>
  );
}
