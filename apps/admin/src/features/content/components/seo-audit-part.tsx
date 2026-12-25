import type { SeoAuditScope } from '@commerce/contracts';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, Select } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.audit;
/** What an audit looks at in the store, in the order of the dashboard menu. */
const TYPES = [
  'product',
  'category',
  'collection',
  'brand',
  'page',
  'menu_item',
  'url_redirect',
  'seo_settings',
] as const;
const ALL = '*';

/** F21 §8.9.3: an audit of some kinds of items, or of one channel. */
export function SeoAuditPartDialog({
  channels,
  running,
  onRun,
  onClose,
}: {
  channels: readonly { id: string; name: string }[];
  running: boolean;
  onRun: (scope: SeoAuditScope) => void;
  onClose: () => void;
}) {
  const t = useT();
  const [types, setTypes] = useState<readonly (typeof TYPES)[number][]>([]);
  const [channel, setChannel] = useState(ALL);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.part.title)}
      footer={
        <Button
          variant="primary"
          disabled={running || types.length === 0}
          onClick={() => {
            onRun({
              entity_types: [...types],
              ...(channel === ALL ? {} : { channels: [channel] }),
            });
          }}
        >
          {t(running ? m.running : m.part.run)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        <p className="text-muted-fg text-sm">{t(m.part.help)}</p>
        <fieldset className="grid gap-2 sm:grid-cols-2">
          <legend className="mb-2 text-sm font-medium">{t(m.part.types)}</legend>
          {TYPES.map((type) => (
            <label key={type} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={types.includes(type)}
                onCheckedChange={(checked) => {
                  setTypes((held) =>
                    checked ? [...held, type] : held.filter((other) => other !== type),
                  );
                }}
              />
              {t(m.entityTypes[type])}
            </label>
          ))}
        </fieldset>
        {channels.length < 2 ? null : (
          <Field id="audit-channel" label={t(m.part.channel)}>
            <Select
              id="audit-channel"
              value={channel}
              onValueChange={setChannel}
              options={[
                { value: ALL, label: t(m.part.allChannels) },
                ...channels.map(({ id, name }) => ({ value: id, label: name })),
              ]}
            />
          </Field>
        )}
      </div>
    </Dialog>
  );
}
