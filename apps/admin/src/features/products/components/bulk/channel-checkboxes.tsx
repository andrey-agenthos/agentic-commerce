import { useT } from '../../../../shared/i18n';
import { Checkbox } from '../../../../shared/ui';
import { productMessages as m } from '../../lib/messages';

type ChannelCheckboxesProps = {
  channels: readonly { id: string; code: string; name: string }[];
  value: readonly string[];
  onChange: (value: string[]) => void;
};

/** A checkbox per channel: the channel pickers of the bulk dialogs. */
export function ChannelCheckboxes({ channels, value, onChange }: ChannelCheckboxesProps) {
  const t = useT();
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1 font-medium">{t(m.bulk.channels)}</legend>
      {channels.map((channel) => (
        <label key={channel.id} className="flex items-center gap-2">
          <Checkbox
            checked={value.includes(channel.id)}
            onCheckedChange={(checked) => {
              onChange(checked ? [...value, channel.id] : value.filter((id) => id !== channel.id));
            }}
          />
          {t(m.channelLabel, { name: channel.name, code: channel.code })}
        </label>
      ))}
    </fieldset>
  );
}
