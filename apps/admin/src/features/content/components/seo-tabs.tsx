import {
  SEO_DELETED_ENTITY_BEHAVIORS,
  SEO_DELETED_ENTITY_KINDS,
  SEO_STRUCTURED_DATA_KEYS,
  SEO_VERIFICATION_KEYS,
  SITEMAP_CHANGEFREQ_VALUES,
  SITEMAP_CONFIG_TYPE_VALUES,
} from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Controller, useWatch } from 'react-hook-form';
import { useFormat, useT } from '../../../shared/i18n';
import { CountrySelect, ImageField } from '../../../shared/inputs';
import { SettingsField, SettingsRow, SettingsSection } from '../../../shared/settings';
import { Checkbox, RadioGroup, RadioGroupItem, Select, Switch } from '../../../shared/ui';
import { pageTypesQuery } from '../api/queries';
import { contentMessages } from '../lib/messages';
import {
  ALL_PAGE_TYPES,
  ORG_TYPES,
  PATTERN_KINDS,
  TEMPLATE_KINDS,
  pageTypesOf,
  robotsWarnings,
} from '../lib/seo-form';
import { PATTERN_TOKENS, ROBOTS_TOKENS, SEARCH_TOKENS, TEMPLATE_TOKENS } from '../lib/seo-tokens';
import { SeoSwitch, SeoTemplate, SeoText, type SeoTabProps } from './seo-fields';

const m = contentMessages.seo;

export function SeoGeneralTab({
  control,
  client,
  disabled,
  nonProduction,
}: SeoTabProps & { nonProduction: boolean }) {
  const t = useT();
  const format = useFormat();
  const description = useWatch({ control, name: 'meta_description' });
  return (
    <>
      {nonProduction ? (
        <p className="bg-info-bg text-info-fg rounded-md px-3 py-2 text-sm">
          {t(m.general.nonProduction)}
        </p>
      ) : null}
      <SettingsSection title={t(m.sections.search)} description={t(m.sections.searchHelp)}>
        <SettingsRow>
          <SeoText
            control={control}
            name="meta_description"
            label={t(m.general.metaDescription)}
            help={t(m.general.metaDescriptionHint, { count: description.length })}
            rows={3}
            maxLength={300}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.sections.social)} description={t(m.sections.socialHelp)}>
        <SettingsRow>
          <Controller
            control={control}
            name="og_image"
            render={({ field }) => (
              <ImageField
                label={t(m.general.ogImage)}
                client={client}
                value={field.value}
                onChange={field.onChange}
                disabled={disabled}
                minWidth={600}
                minHeight={315}
              />
            )}
          />
        </SettingsRow>
        <SettingsRow columns={2}>
          <SeoText
            control={control}
            name="twitter_site"
            label={t(m.general.twitter)}
            help={t(m.general.twitterHelp)}
            placeholder="@"
          />
          <SeoText
            control={control}
            name="facebook_app_id"
            label={t(m.general.facebookAppId)}
            help={t(m.general.facebookHelp)}
            inputMode="numeric"
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection
        title={t(m.general.verification)}
        description={t(m.sections.verificationHelp, {
          services: format.list(
            SEO_VERIFICATION_KEYS.map((key) => t(m.general.verificationKeys[key])),
          ),
        })}
      >
        <SettingsRow columns={2}>
          {SEO_VERIFICATION_KEYS.map((key) => (
            <SeoText
              key={key}
              control={control}
              name={`verification.${key}`}
              label={t(m.general.verificationKeys[key])}
              className="font-mono"
            />
          ))}
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

export function SeoUrlsTab({ control, disabled }: SeoTabProps) {
  const t = useT();
  const strategy = useWatch({ control, name: 'locale_url_strategy' });
  return (
    <>
      <SettingsSection title={t(m.urls.patterns)} description={t(m.urls.patternsHint)}>
        {PATTERN_KINDS.map((kind) => (
          <SettingsRow key={kind}>
            <SeoTemplate
              control={control}
              name={`patterns.${kind}`}
              label={t(m.urls.types[kind])}
              tokens={PATTERN_TOKENS[kind]}
              disabled={disabled}
            />
          </SettingsRow>
        ))}
        <SettingsRow>
          <SeoText
            control={control}
            name="patterns.search"
            label={t(m.urls.types.search)}
            help={t(m.urls.searchHelp)}
            className="font-mono"
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.urls.localeStrategy)} description={t(m.urls.localeHelp)}>
        <SettingsRow>
          <Controller
            control={control}
            name="locale_url_strategy"
            render={({ field }) => (
              <RadioGroup
                aria-label={t(m.urls.localeStrategy)}
                value={field.value}
                onValueChange={field.onChange}
                className="flex flex-col gap-2"
              >
                {(
                  [
                    ['path_prefix', t(m.urls.localePrefix)],
                    ['none', t(m.urls.localeNone)],
                  ] as const
                ).map(([value, label]) => (
                  <label key={value} className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value={value} aria-label={label} />
                    {label}
                  </label>
                ))}
              </RadioGroup>
            )}
          />
        </SettingsRow>
        {strategy === 'path_prefix' ? (
          <SettingsRow>
            <SeoSwitch
              control={control}
              name="prefix_default_locale"
              label={t(m.urls.prefixDefault)}
              help={t(m.urls.prefixDefaultHelp)}
              disabled={disabled}
            />
          </SettingsRow>
        ) : null}
      </SettingsSection>
      <SettingsSection title={t(m.sections.redirects)} description={t(m.sections.redirectsHelp)}>
        <SettingsRow>
          <SeoSwitch
            control={control}
            name="auto_redirect"
            label={t(m.urls.autoRedirect)}
            help={t(m.urls.autoRedirectHint)}
            disabled={disabled}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(m.urls.deleted)} description={t(m.urls.deletedHint)}>
        <SettingsRow columns={2}>
          {SEO_DELETED_ENTITY_KINDS.map((kind) => (
            <Controller
              key={kind}
              control={control}
              name={`deleted.${kind}`}
              render={({ field }) => (
                <SettingsField id={`seo-deleted-${kind}`} label={t(m.urls.deletedKinds[kind])}>
                  {(props) => (
                    <Select
                      {...props}
                      value={field.value}
                      onValueChange={field.onChange}
                      disabled={disabled}
                      options={SEO_DELETED_ENTITY_BEHAVIORS.map((value) => ({
                        value,
                        label: t(m.urls.deletedBehaviors[value]),
                      }))}
                    />
                  )}
                </SettingsField>
              )}
            />
          ))}
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

export function SeoTitlesTab({ control, disabled }: SeoTabProps) {
  const t = useT();
  return (
    <>
      <p className="text-muted-fg text-sm">{t(m.titles.localesHint)}</p>
      {TEMPLATE_KINDS.map((kind) => (
        <SettingsSection
          key={kind}
          title={t(m.titles.types[kind])}
          description={t(m.titles.typeHelp[kind])}
        >
          <SettingsRow>
            <SeoTemplate
              control={control}
              name={`titles.${kind}`}
              label={t(m.titles.title)}
              tokens={TEMPLATE_TOKENS[kind]}
              maxLength={255}
              disabled={disabled}
            />
          </SettingsRow>
          <SettingsRow>
            <SeoTemplate
              control={control}
              name={`descriptions.${kind}`}
              label={t(m.titles.descriptionTemplate)}
              tokens={TEMPLATE_TOKENS[kind]}
              maxLength={500}
              rows={2}
              disabled={disabled}
            />
          </SettingsRow>
        </SettingsSection>
      ))}
      <SettingsSection title={t(m.sections.custom)} description={t(m.sections.customHelp)}>
        <SettingsRow>
          <SeoSwitch
            control={control}
            name="apply_template_to_custom_titles"
            label={t(m.titles.applyToCustom)}
            help={t(m.titles.applyHelp)}
            disabled={disabled}
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

/** The channels whose settings can differ, and the one being edited (null: all channels). */
export type SeoChannelProps = SeoTabProps & {
  channels: readonly { slug: string; name: string }[];
  channel: string | null;
  onChannelChange: (slug: string | null) => void;
};

const ALL_CHANNELS = '*';

/** Settings for all channels, or what one channel does differently (F21 §8.6.1, §8.7). */
function SeoChannelSelect({
  channels,
  channel,
  onChannelChange,
}: Pick<SeoChannelProps, 'channels' | 'channel' | 'onChannelChange'>) {
  const t = useT();
  if (channels.length < 2) return null;
  return (
    <SettingsRow columns={2}>
      <SettingsField
        id="seo-channel"
        label={t(m.channel.label)}
        help={channel === null ? undefined : t(m.channel.hint)}
      >
        {(props) => (
          <Select
            {...props}
            value={channel ?? ALL_CHANNELS}
            onValueChange={(next) => {
              onChannelChange(next === ALL_CHANNELS ? null : next);
            }}
            options={[
              { value: ALL_CHANNELS, label: t(m.channel.all) },
              ...channels.map(({ slug, name }) => ({ value: slug, label: name })),
            ]}
          />
        )}
      </SettingsField>
    </SettingsRow>
  );
}

export function SeoRobotsTab({ control, disabled, ...channels }: SeoChannelProps) {
  const t = useT();
  const { channel } = channels;
  const name = channel === null ? 'robots' : (`channels.${channel}.robots` as const);
  const issues = robotsWarnings(useWatch({ control, name }));
  return (
    <SettingsSection
      title={t(m.tabs.robots)}
      description={t(channel === null ? m.robots.hint : m.robots.channelHint)}
    >
      <SeoChannelSelect {...channels} />
      <SettingsRow>
        <SeoTemplate
          key={name}
          control={control}
          name={name}
          label={t(m.robots.text)}
          tokens={ROBOTS_TOKENS}
          disabled={disabled}
          rows={14}
          className="min-h-72 font-mono"
          example={false}
        />
        {issues.length > 0 ? (
          <p role="note" className="text-warn-fg text-sm">
            {t(m.robots.warnings, { lines: issues.join(', ') })}
          </p>
        ) : null}
      </SettingsRow>
    </SettingsSection>
  );
}

const PRIORITIES = ['1', '0.9', '0.8', '0.7', '0.6', '0.5', '0.4', '0.3', '0.2', '0.1'];

/** Which kinds of pages the sitemap lists; every kind, new ones too, until one is left out. */
function SeoPageTypes({
  control,
  client,
  disabled,
  base,
}: SeoTabProps & { base: 'sitemap' | `channels.${string}.sitemap` }) {
  const t = useT();
  const included = useWatch({ control, name: `${base}.types.page.enabled` });
  const { data } = useQuery(pageTypesQuery(client, client.environmentId ?? ''));
  const types = data?.items ?? [];
  if (!included || types.length < 2) return null;
  return (
    <SettingsRow>
      <Controller
        control={control}
        name={`${base}.page_types`}
        render={({ field }) => {
          const chosen = pageTypesOf(field.value) ?? types.map(({ id }) => id);
          return (
            <fieldset>
              <legend className="mb-2 text-sm font-medium">{t(m.sitemaps.pageTypes)}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {types.map(({ id, name }) => (
                  <label key={id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={chosen.includes(id)}
                      disabled={disabled}
                      onCheckedChange={(checked) => {
                        const next = checked
                          ? [...chosen, id]
                          : chosen.filter((other) => other !== id);
                        field.onChange(
                          types.every((type) => next.includes(type.id))
                            ? ALL_PAGE_TYPES
                            : next.join(','),
                        );
                      }}
                    />
                    {name}
                  </label>
                ))}
              </div>
            </fieldset>
          );
        }}
      />
    </SettingsRow>
  );
}

export function SeoSitemapsTab({ control, client, disabled, ...channels }: SeoChannelProps) {
  const t = useT();
  const format = useFormat();
  const { channel } = channels;
  const base = channel === null ? 'sitemap' : (`channels.${channel}.sitemap` as const);
  const inherited = t(channel === null ? m.sitemaps.defaultFreq : m.channel.same);
  return (
    <>
      <SettingsSection title={t(m.tabs.sitemaps)} description={t(m.sitemaps.help)}>
        <SeoChannelSelect {...channels} />
        <SettingsRow>
          <SeoSwitch
            control={control}
            name={`${base}.enabled`}
            label={t(m.sitemaps.enabled)}
            help={t(m.sitemaps.enabledHelp)}
            disabled={disabled}
          />
        </SettingsRow>
        <SettingsRow columns={2}>
          <SeoText
            control={control}
            name={`${base}.max_urls`}
            label={t(m.sitemaps.maxUrls)}
            help={t(channel === null ? m.sitemaps.maxUrlsHint : m.sitemaps.maxUrlsChannelHint)}
            {...(channel === null ? { placeholder: '10000' } : {})}
            inputMode="numeric"
          />
        </SettingsRow>
        {(['exclude_out_of_stock', 'images', 'alternates'] as const).map((key) => (
          <SettingsRow key={key}>
            <SeoSwitch
              control={control}
              name={`${base}.${key}`}
              label={t(m.sitemaps.options[key])}
              help={t(m.sitemaps.optionsHelp[key])}
              disabled={disabled}
            />
          </SettingsRow>
        ))}
      </SettingsSection>
      <SettingsSection title={t(m.sitemaps.types)} description={t(m.sitemaps.typesHelp)}>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-fg border-border border-b text-left text-xs">
                <th className="px-5 py-2.5 font-medium">{t(m.sitemaps.content)}</th>
                <th className="px-3 py-2.5 font-medium">{t(m.sitemaps.included)}</th>
                <th className="px-3 py-2.5 font-medium">{t(m.sitemaps.priority)}</th>
                <th className="px-3 py-2.5 font-medium">{t(m.sitemaps.changefreq)}</th>
              </tr>
            </thead>
            <tbody className="divide-border divide-y">
              {SITEMAP_CONFIG_TYPE_VALUES.map((type) => {
                const name = t(m.sitemaps.typeNames[type]);
                const labelOf = (column: string) => `${name}: ${column}`;
                return (
                  <tr key={type}>
                    <th scope="row" className="px-5 py-2.5 text-left font-medium">
                      {name}
                    </th>
                    <td className="px-3 py-2.5">
                      <Controller
                        control={control}
                        name={`${base}.types.${type}.enabled`}
                        render={({ field }) => (
                          <Switch
                            aria-label={labelOf(t(m.sitemaps.included))}
                            checked={field.value}
                            disabled={disabled}
                            onCheckedChange={field.onChange}
                          />
                        )}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Controller
                        control={control}
                        name={`${base}.types.${type}.priority`}
                        render={({ field }) => (
                          <Select
                            aria-label={labelOf(t(m.sitemaps.priority))}
                            value={field.value === '' ? 'default' : field.value}
                            disabled={disabled}
                            onValueChange={(next) => {
                              field.onChange(next === 'default' ? '' : next);
                            }}
                            options={[
                              { value: 'default', label: inherited },
                              // A value set through the API that is not on the list stays.
                              ...(field.value === '' || PRIORITIES.includes(field.value)
                                ? []
                                : [field.value]
                              )
                                .concat(PRIORITIES)
                                .map((value) => ({
                                  value,
                                  label: format.number(Number(value.replace(',', '.'))),
                                })),
                            ]}
                          />
                        )}
                      />
                    </td>
                    <td className="px-3 py-2">
                      <Controller
                        control={control}
                        name={`${base}.types.${type}.changefreq`}
                        render={({ field }) => (
                          <Select
                            aria-label={labelOf(t(m.sitemaps.changefreq))}
                            value={field.value === '' ? 'default' : field.value}
                            disabled={disabled}
                            onValueChange={(next) => {
                              field.onChange(next === 'default' ? '' : next);
                            }}
                            options={[
                              { value: 'default', label: inherited },
                              ...SITEMAP_CHANGEFREQ_VALUES.map((value) => ({
                                value,
                                label: t(m.sitemaps.freqs[value]),
                              })),
                            ]}
                          />
                        )}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <SeoPageTypes
          key={base}
          control={control}
          client={client}
          disabled={disabled}
          base={base}
        />
      </SettingsSection>
      <SettingsSection title={t(m.sitemaps.paths)} description={t(m.sitemaps.pathsHelp)}>
        <SettingsRow>
          <SeoText
            control={control}
            name={`${base}.custom_urls`}
            label={t(m.sitemaps.customUrls)}
            help={t(m.sitemaps.customUrlsHint)}
            rows={4}
            className="font-mono"
          />
        </SettingsRow>
        <SettingsRow>
          <SeoText
            control={control}
            name={`${base}.exclude_paths`}
            label={t(m.sitemaps.excludePaths)}
            help={t(m.sitemaps.excludePathsHint)}
            rows={4}
            className="font-mono"
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}

export function SeoStructuredTab({ control, client, disabled }: SeoTabProps) {
  const t = useT();
  const searchBox = useWatch({ control, name: 'search_action' });
  const s = m.structured;
  return (
    <>
      <SettingsSection title={t(s.enabled)} description={t(s.enabledHelp)}>
        {SEO_STRUCTURED_DATA_KEYS.map((key) => (
          <SettingsRow key={key} className="py-3">
            <SeoSwitch
              control={control}
              name={`structured.${key}`}
              label={t(s.kinds[key])}
              disabled={disabled}
            />
          </SettingsRow>
        ))}
      </SettingsSection>
      <SettingsSection title={t(s.organization)} description={t(s.organizationHelp)}>
        <SettingsRow>
          <Controller
            control={control}
            name="org.logo"
            render={({ field }) => (
              <ImageField
                label={t(s.logo)}
                client={client}
                value={field.value}
                onChange={field.onChange}
                disabled={disabled}
              />
            )}
          />
        </SettingsRow>
        <SettingsRow columns={2}>
          <SeoText control={control} name="org.name" label={t(s.name)} />
          <SeoText control={control} name="org.legal_name" label={t(s.legalName)} />
          <Controller
            control={control}
            name="org.type"
            render={({ field }) => (
              <SettingsField id="seo-org-type" label={t(s.orgType)}>
                {(props) => (
                  <Select
                    {...props}
                    value={field.value}
                    onValueChange={field.onChange}
                    disabled={disabled}
                    options={ORG_TYPES.map((value) => ({ value, label: t(s.orgTypes[value]) }))}
                  />
                )}
              </SettingsField>
            )}
          />
          <SeoText control={control} name="org.vat_id" label={t(s.vatId)} />
          <SeoText control={control} name="org.url" label={t(s.url)} type="url" />
        </SettingsRow>
        <SettingsRow columns={2}>
          <SeoText control={control} name="org.street" label={t(s.street)} />
          <SeoText control={control} name="org.city" label={t(s.city)} />
          <SeoText control={control} name="org.postal_code" label={t(s.postalCode)} />
          <Controller
            control={control}
            name="org.country"
            render={({ field }) => (
              <SettingsField id="seo-org-country" label={t(s.country)}>
                {(props) => (
                  <CountrySelect
                    {...props}
                    api={client}
                    label={t(s.country)}
                    value={field.value}
                    onChange={field.onChange}
                    disabled={disabled}
                  />
                )}
              </SettingsField>
            )}
          />
        </SettingsRow>
        <SettingsRow>
          <SeoText
            control={control}
            name="org.same_as"
            label={t(s.sameAs)}
            help={t(s.sameAsHint)}
            rows={3}
          />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={t(s.extras)} description={t(s.extrasHelp)}>
        <SettingsRow>
          <SeoSwitch
            control={control}
            name="search_action"
            label={t(s.searchAction)}
            help={t(s.searchActionHelp)}
            disabled={disabled}
          />
          {searchBox ? (
            <SeoTemplate
              control={control}
              name="search_template"
              label={t(s.searchTemplate)}
              tokens={SEARCH_TOKENS}
              disabled={disabled}
            />
          ) : null}
        </SettingsRow>
        <SettingsRow>
          <SeoSwitch
            control={control}
            name="breadcrumbs_home"
            label={t(s.breadcrumbsHome)}
            help={t(s.breadcrumbsHomeHelp)}
            disabled={disabled}
          />
        </SettingsRow>
      </SettingsSection>
    </>
  );
}
