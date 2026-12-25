import { useT } from '../../../shared/i18n';
import { UnitInput } from '../../../shared/ui';
import { loyaltyMessages } from '../lib/messages';

const m = loyaltyMessages;

/** BR-F20-03: how many days of past orders earn points when the program starts. */
export function HistoryDaysField({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  const t = useT();
  return (
    <label className="flex flex-col gap-1 text-sm">
      {t(m.action.historyDays)}
      <UnitInput
        type="number"
        min={0}
        max={365}
        placeholder="0"
        unit={t(m.action.days)}
        value={value}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
      <span className="text-muted-fg text-xs">{t(m.action.historyHint)}</span>
    </label>
  );
}
