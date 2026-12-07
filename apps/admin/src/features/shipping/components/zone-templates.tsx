import { useT } from '../../../shared/i18n';
import { Button, Popover } from '../../../shared/ui';
import { shippingMessages as m } from '../lib/messages';
import { ZONE_TEMPLATES, type ZoneTemplate } from '../lib/zone-form';

/** "Use a template" of the empty state: Poland domestic, EU and Rest of world, prefilled (F17 §12.1). */
export function ZoneTemplates({ onPick }: { onPick: (template: ZoneTemplate) => void }) {
  const t = useT();
  return (
    <Popover trigger={<Button>{t(m.useTemplate)}</Button>}>
      <ul className="flex flex-col gap-1">
        {ZONE_TEMPLATES.map((template) => (
          <li key={template}>
            <Button
              variant="ghost"
              className="w-full justify-start"
              onClick={() => {
                onPick(template);
              }}
            >
              {t(m.templates[template])}
            </Button>
          </li>
        ))}
      </ul>
    </Popover>
  );
}
