import type { TriggerConfig } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import type { ListRow } from '../../../shared/list';
import { startText } from '../lib/labels';

function StartText({ row }: { row: ListRow }) {
  const t = useT();
  const start = startText(row['starts_when'] as TriggerConfig | undefined);
  return start ? <span className="truncate">{t(start)}</span> : null;
}

export const startCell = (row: ListRow) => <StartText row={row} />;
