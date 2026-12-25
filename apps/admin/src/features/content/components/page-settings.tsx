import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import { pageList, type DashboardContext } from '@commerce/contracts';
import { useId } from 'react';
import { Controller, type Control } from 'react-hook-form';
import { Card, CheckboxField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker, type PickerOption } from '../../../shared/inputs';
import { Checkbox } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';
import type { PageFormValues } from '../lib/page-form';

const m = contentMessages.editor.settings;

/** Status and visibility of a page (F21 §12.4): dates, channels and the parent page. */
export function PageSettings({
  control,
  allChannels,
  channels,
  timeZone,
  client,
  pageId,
  typeId,
  hierarchical,
  canWrite,
  canPublish,
}: {
  control: Control<PageFormValues>;
  allChannels: boolean;
  channels: DashboardContext['channels'];
  timeZone: string;
  client: ApiClientOptions & { environmentId: string };
  /** Null while the page is new. */
  pageId: string | null;
  typeId: string;
  hierarchical: boolean;
  canWrite: boolean;
  canPublish: boolean;
}) {
  const t = useT();
  const id = useId();
  const parents = async (search: string): Promise<PickerOption[]> => {
    const found = await callOperation(client, pageList, {
      first: 20,
      search,
      filter: { page_type_id: { eq: typeId } },
    });
    return found.items
      .filter((item) => item.id !== pageId)
      .map((item) => ({ id: item.id, label: item.title, secondary: item.path ?? undefined }));
  };
  return (
    <Card title={t(m.title)}>
      <div className="flex flex-col gap-4">
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          {(['published_at', 'unpublish_at'] as const).map((name) => (
            <Controller
              key={name}
              control={control}
              name={name}
              render={({ field }) => (
                <DateTimeInput
                  mode="datetime"
                  label={t(m[name])}
                  value={field.value}
                  onChange={field.onChange}
                  timeZone={timeZone}
                  disabled={!canPublish}
                />
              )}
            />
          ))}
        </div>
        <p className="text-muted-fg text-xs">{t(m.datesHint)}</p>
        <CheckboxField
          control={control}
          name="all_channels"
          label={t(m.allChannels)}
          disabled={!canWrite}
        />
        {allChannels ? null : (
          <Controller
            control={control}
            name="channel_ids"
            render={({ field }) => (
              <div role="group" aria-label={t(m.channels)} className="flex flex-col gap-2 pl-6">
                {channels.map((channel) => (
                  <div key={channel.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      id={`${id}-${channel.id}`}
                      checked={field.value.includes(channel.id)}
                      disabled={!canWrite}
                      onCheckedChange={(next) => {
                        field.onChange(
                          next
                            ? [...field.value, channel.id]
                            : field.value.filter((held) => held !== channel.id),
                        );
                      }}
                    />
                    <label htmlFor={`${id}-${channel.id}`}>{channel.name}</label>
                  </div>
                ))}
              </div>
            )}
          />
        )}
        {hierarchical ? (
          <Controller
            control={control}
            name="parent"
            render={({ field }) => (
              <EntityPicker
                label={t(m.parent)}
                value={field.value}
                onChange={field.onChange}
                search={parents}
                queryKey={['page.list', client.environmentId, 'parent', typeId]}
                disabled={!canWrite}
              />
            )}
          />
        ) : null}
      </div>
    </Card>
  );
}
