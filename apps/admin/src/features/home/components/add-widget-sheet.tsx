import { HOME_WIDGETS, HOME_WIDGET_KEYS, type HomeWidgetKey } from '@commerce/contracts';
import { useT } from '../../../shared/i18n';
import { Button, Sheet } from '../../../shared/ui';
import { homeMessages as m } from '../lib/messages';

/** The catalog of §8.7.1, only with what the viewer may see. */
export function AddWidgetSheet({
  allowed,
  onAdd,
  onClose,
}: {
  allowed: (permission: string) => boolean;
  onAdd: (key: HomeWidgetKey) => void;
  onClose: () => void;
}) {
  const t = useT();
  return (
    <Sheet
      open
      onOpenChange={onClose}
      title={t(m.customize.addTitle)}
      description={t(m.customize.addBody)}
    >
      <ul className="flex flex-col gap-2">
        {HOME_WIDGET_KEYS.filter((key) => HOME_WIDGETS[key].permissions.every(allowed)).map(
          (key) => (
            <li
              key={key}
              className="border-border flex items-center gap-3 rounded-lg border p-3 text-sm"
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-medium">{t(m.widgets[key].title)}</span>
                <span className="text-muted-fg text-xs">{t(m.widgets[key].about)}</span>
              </span>
              <Button
                variant="secondary"
                aria-label={`${t(m.customize.add)}: ${t(m.widgets[key].title)}`}
                onClick={() => {
                  onAdd(key);
                }}
              >
                {t(m.customize.add)}
              </Button>
            </li>
          ),
        )}
      </ul>
    </Sheet>
  );
}
