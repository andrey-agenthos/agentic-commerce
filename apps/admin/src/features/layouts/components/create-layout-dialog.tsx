import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  pageTypeList,
  productTypeList,
  storefrontLayoutCreate,
  type DashboardContext,
  type LayoutTargets,
  type StorefrontLayout,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useI18n, useT } from '../../../shared/i18n';
import { Button, Dialog, Select } from '../../../shared/ui';
import { refreshLayouts, type Client } from '../api/queries';
import { ENTITY_TYPES, type EntityType } from '../lib/entities';
import { labelText } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';
import { targetName } from '../lib/target';
import { EntityField } from './entity-field';

type Storefront = LayoutTargets['clients'][number];
type Scope = 'all' | 'group' | 'one';

const NO_NAMES: ReadonlyMap<string, string> = new Map();

/** What a layout of the storefront can change: `home`, `custom:<key>` or an entity type. */
function subjects(storefront: Storefront | undefined): string[] {
  const templates = storefront?.templates ?? [];
  const has = (type: string) =>
    templates.some((template) => (template.targets as string[]).includes(type));
  return [
    ...(has('home') ? ['home'] : []),
    ...templates.flatMap((template) => template.custom_keys.map((key) => `custom:${key}`)),
    ...ENTITY_TYPES.filter(has),
  ];
}

/** F27 §12.2 **New layout**: the shop, what it changes, the channel, and the template. */
export function CreateLayoutDialog({
  storefronts,
  channels,
  client,
  open,
  onOpenChange,
  onCreated,
}: {
  storefronts: readonly Storefront[];
  channels: DashboardContext['channels'];
  client: Client;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCreated: (layout: StorefrontLayout) => void;
}) {
  const t = useT();
  const { language } = useI18n();
  const queryClient = useQueryClient();
  const [storefrontKey, setStorefrontKey] = useState(storefronts[0]?.key ?? '');
  const [chosen, setSubject] = useState('');
  const [scope, setScope] = useState<Scope>('all');
  const [group, setGroup] = useState('');
  const [entityId, setEntityId] = useState<string | null>(null);
  const [channelId, setChannelId] = useState('');
  const [chosenTemplate, setTemplate] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const storefront = storefronts.find((entry) => entry.key === storefrontKey);
  const options = subjects(storefront);
  const subject = options.includes(chosen) ? chosen : (options[0] ?? '');
  const customKey = subject.startsWith('custom:') ? subject.slice('custom:'.length) : null;
  const entity = (ENTITY_TYPES as readonly string[]).includes(subject)
    ? (subject as EntityType)
    : null;
  const grouped = entity === 'product' || entity === 'page';
  const templates = (storefront?.templates ?? []).filter((template) =>
    customKey === null
      ? (template.targets as string[]).includes(subject)
      : template.custom_keys.includes(customKey),
  );
  const template = templates.find((entry) => entry.key === chosenTemplate) ?? templates[0];
  const served = channels.filter(
    (channel) =>
      !storefront ||
      storefront.channel_ids.length === 0 ||
      storefront.channel_ids.includes(channel.id),
  );
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: the environment id in the key identifies the client
  const groups = useQuery({
    queryKey: ['layout-groups', client.environmentId, entity],
    queryFn: async () => {
      const operation = entity === 'page' ? pageTypeList : productTypeList;
      return (await callOperation(client, operation, { first: 100 })).items.map((item) => ({
        value: item.slug,
        label: item.name,
      }));
    },
    enabled: grouped && scope === 'group',
  });
  const complete =
    template !== undefined &&
    (entity === null || scope === 'all' || (scope === 'group' ? group !== '' : entityId !== null));

  const create = async () => {
    if (!template) return;
    setSaving(true);
    setProblem(null);
    try {
      const layout = await callOperation(client, storefrontLayoutCreate, {
        client_key: storefrontKey,
        template_key: template.key,
        target:
          customKey !== null
            ? { type: 'custom', key: customKey }
            : entity === null
              ? { type: 'home' }
              : {
                  type: entity,
                  ...(scope === 'group' ? { key: group } : {}),
                  ...(scope === 'one' ? { id: entityId } : {}),
                },
        ...(channelId === '' ? {} : { channel_id: channelId }),
      });
      await refreshLayouts(queryClient);
      onCreated(layout);
    } catch (error) {
      const refused = error instanceof ApiRequestError && error.body !== null;
      setProblem(
        !refused
          ? t(m.create.failed)
          : error.code === 'UNIQUE'
            ? t(m.create.exists)
            : error.message,
      );
      setSaving(false);
    }
  };

  const subjectLabel = (value: string) =>
    value === 'home' || value.startsWith('custom:')
      ? targetName(
          value === 'home'
            ? { type: 'home', id: null, key: null }
            : { type: 'custom', id: null, key: value.slice('custom:'.length) },
          { t, language, client: storefront, names: NO_NAMES },
        )
      : t(m.create.kinds[value as EntityType]);

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.create.title)}
      footer={
        <>
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            {t(m.create.cancel)}
          </Button>
          <Button variant="primary" disabled={!complete || saving} onClick={() => void create()}>
            {t(m.create.submit)}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4">
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}
        {storefronts.length > 1 ? (
          <Field id="layout-storefront" label={t(m.create.storefront)}>
            <Select
              id="layout-storefront"
              value={storefrontKey}
              onValueChange={(next) => {
                setStorefrontKey(next);
                setChannelId('');
              }}
              options={storefronts.map((entry) => ({ value: entry.key, label: entry.name }))}
            />
          </Field>
        ) : null}
        <Field id="layout-subject" label={t(m.create.what)}>
          <Select
            id="layout-subject"
            value={subject}
            onValueChange={(next) => {
              setSubject(next);
              setScope('all');
              setGroup('');
              setEntityId(null);
            }}
            options={options.map((value) => ({ value, label: subjectLabel(value) }))}
          />
        </Field>
        {entity === null ? null : (
          <Field id="layout-scope" label={t(m.create.scope)}>
            <Select
              id="layout-scope"
              value={scope}
              onValueChange={(next) => {
                setScope(next as Scope);
              }}
              options={(grouped
                ? (['all', 'group', 'one'] as const)
                : (['all', 'one'] as const)
              ).map((value) => ({ value, label: t(m.create.scopes[value]) }))}
            />
          </Field>
        )}
        {grouped && scope === 'group' ? (
          <Field id="layout-group" label={t(m.create.group)}>
            <Select
              id="layout-group"
              value={group}
              onValueChange={setGroup}
              options={groups.data ?? []}
            />
          </Field>
        ) : null}
        {entity !== null && scope === 'one' ? (
          <EntityField
            type={entity}
            label={t(m.entities[entity])}
            client={client}
            value={entityId}
            onChange={setEntityId}
            disabled={false}
          />
        ) : null}
        {served.length > 1 ? (
          <Field id="layout-channel" label={t(m.create.channel)}>
            <Select
              id="layout-channel"
              value={channelId}
              onValueChange={setChannelId}
              options={[
                { value: '', label: t(m.list.allChannels) },
                ...served.map((channel) => ({ value: channel.id, label: channel.name })),
              ]}
            />
          </Field>
        ) : null}
        {templates.length > 1 ? (
          <Field id="layout-template" label={t(m.create.template)}>
            <Select
              id="layout-template"
              value={template?.key ?? ''}
              onValueChange={setTemplate}
              options={templates.map((entry) => ({
                value: entry.key,
                label: labelText(entry.label, language, entry.key),
              }))}
            />
          </Field>
        ) : null}
      </div>
    </Dialog>
  );
}
