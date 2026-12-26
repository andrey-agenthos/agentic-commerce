import { HOME_QUICK_ACTIONS, HOME_WIDGETS } from '@commerce/contracts';
import { useId, useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Select, UnitInput } from '../../../shared/ui';
import type { LayoutWidget } from '../lib/grid';
import { homeMessages as m } from '../lib/messages';

const NUMBERS = {
  older_than_hours: { label: m.config.olderThan, unit: m.config.hours, hint: m.config.hoursHint },
  limit: { label: m.config.limit, unit: m.config.limit, hint: m.config.limitHint },
} as const;

/** The settings of one card; the schema of the catalog decides what is valid. */
export function ConfigureDialog({
  widget,
  onApply,
  onClose,
}: {
  widget: LayoutWidget;
  onApply: (config: Record<string, unknown>) => void;
  onClose: () => void;
}) {
  const t = useT();
  const id = useId();
  const [config, setConfig] = useState(widget.config);
  const set = (key: string, value: unknown) => {
    setConfig({ ...config, [key]: value });
  };
  const parsed = HOME_WIDGETS[widget.widget_key].config.safeParse(config);
  const actions = (config['actions'] ?? []) as string[];

  return (
    <Dialog
      open
      onOpenChange={onClose}
      title={t(m.config.title, { name: t(m.widgets[widget.widget_key].title) })}
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            {t(m.customize.cancel)}
          </Button>
          <Button
            disabled={!parsed.success}
            onClick={() => {
              onApply(config);
            }}
          >
            {t(m.config.save)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {(['older_than_hours', 'limit'] as const)
          .filter((key) => key in widget.config)
          .map((key) => (
            <div key={key} className="flex flex-col gap-1 text-sm">
              <label htmlFor={`${id}-${key}`} className="font-medium">
                {t(NUMBERS[key].label)}
              </label>
              <UnitInput
                id={`${id}-${key}`}
                type="number"
                unit={key === 'limit' ? '' : t(NUMBERS[key].unit)}
                aria-invalid={parsed.success ? undefined : true}
                aria-describedby={`${id}-${key}-hint`}
                defaultValue={String(widget.config[key])}
                onChange={(event) => {
                  const { value } = event.target;
                  set(key, value === '' ? null : Number(value));
                }}
              />
              <span id={`${id}-${key}-hint`} className="text-muted-fg text-xs">
                {t(NUMBERS[key].hint)}
              </span>
            </div>
          ))}
        {'days' in widget.config ? (
          <div className="flex flex-col gap-1 text-sm">
            <span className="font-medium">{t(m.config.period)}</span>
            <Select
              aria-label={t(m.config.period)}
              value={String(config['days'])}
              onValueChange={(value) => {
                set('days', Number(value));
              }}
              options={[7, 30].map((count) => ({
                value: String(count),
                label: t(m.config.days, { count }),
              }))}
            />
          </div>
        ) : null}
        {'actions' in widget.config ? (
          <fieldset className="flex flex-col gap-2 text-sm">
            <legend className="mb-1 font-medium">{t(m.config.actions)}</legend>
            {HOME_QUICK_ACTIONS.map((key) => (
              <label key={key} htmlFor={`${id}-${key}`} className="flex items-center gap-2">
                <Checkbox
                  id={`${id}-${key}`}
                  checked={actions.includes(key)}
                  onCheckedChange={(checked) => {
                    set(
                      'actions',
                      HOME_QUICK_ACTIONS.filter((item) =>
                        item === key ? checked : actions.includes(item),
                      ),
                    );
                  }}
                />
                {t(m.actions[key])}
              </label>
            ))}
            <span className="text-muted-fg text-xs">{t(m.config.actionsHint)}</span>
          </fieldset>
        ) : null}
      </div>
    </Dialog>
  );
}
