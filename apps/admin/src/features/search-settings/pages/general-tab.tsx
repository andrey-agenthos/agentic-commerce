import { ANALYZER_VALUES, SUGGESTION_SECTION_VALUES } from '@commerce/contracts';
import { useQuery, useSuspenseQuery } from '@tanstack/react-query';
import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../shared/access';
import { SelectField, SwitchField } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Select, StatusBadge } from '../../../shared/ui';
import { indexesQuery, searchSettingsQuery } from '../api/queries';
import {
  CheckboxGroupField,
  NumberField,
  NumberSelectField,
  TermsField,
} from '../components/inputs';
import { SettingsForm, SettingsSection, useSettingsScope } from '../components/settings-form';
import { useSearchApi, useSearchContext } from '../hooks/use-search-api';
import { searchMessages as m } from '../lib/messages';
import type { SettingsValues } from '../lib/settings';

const SECTIONS = [
  'analyzer_overrides',
  'query_log',
  'pagination',
  'suggestions',
  'zero_results',
] as const;

/** Settings › Search › General (§12.8). */
export function GeneralTab({ channel }: { channel: string | null }) {
  const t = useT();
  return (
    <SettingsForm channel={channel} sections={SECTIONS}>
      <EngineCard />
      <SettingsSection section="analyzer_overrides" title={t(m.general.languages)}>
        <Languages />
      </SettingsSection>
      <SettingsSection section="query_log" title={t(m.general.queryLog)} defaultOnly>
        <SwitchField name="query_log.log_browse" label={t(m.general.logBrowse)} />
        <div className="grid grid-cols-2 gap-3">
          <NumberField name="query_log.browse_sample_rate" label={t(m.general.browseSampleRate)} />
          <NumberField name="query_log.retention_days" label={t(m.general.retentionDays)} />
        </div>
      </SettingsSection>
      <SettingsSection section="pagination" title={t(m.general.pagination)}>
        <div className="grid grid-cols-3 gap-3">
          <NumberField name="pagination.default_per_page" label={t(m.general.defaultPerPage)} />
          <NumberField name="pagination.max_per_page" label={t(m.general.maxPerPage)} />
          <NumberField name="pagination.max_result_window" label={t(m.general.maxResultWindow)} />
        </div>
      </SettingsSection>
      <SettingsSection section="suggestions" title={t(m.general.suggestions)}>
        <div className="grid grid-cols-2 gap-3">
          <NumberField name="suggestions.min_chars" label={t(m.general.minChars)} />
          <NumberField
            name="suggestions.min_query_frequency_30d"
            label={t(m.general.minQueryFrequency)}
          />
        </div>
        <CheckboxGroupField
          name="suggestions.sections"
          label={t(m.general.sections)}
          options={SUGGESTION_SECTION_VALUES.map((value) => ({
            value,
            label: t(m.suggestionSections[value]),
          }))}
        />
        <div className="grid grid-cols-4 gap-3">
          {SUGGESTION_SECTION_VALUES.map((section) => (
            <NumberField
              key={section}
              name={`suggestions.limits.${section}`}
              label={t(m.general.limitFor, { section: t(m.suggestionSections[section]) })}
            />
          ))}
        </div>
        <TermsField name="suggestions.blocklist" label={t(m.general.blocklist)} />
      </SettingsSection>
      <SettingsSection section="zero_results" title={t(m.general.zeroResults)}>
        <SwitchField name="zero_results.relax_operator" label={t(m.general.relaxOperator)} />
        <SwitchField name="zero_results.did_you_mean" label={t(m.general.didYouMean)} />
        <div className="grid grid-cols-3 gap-3">
          <NumberSelectField
            name="zero_results.max_edit_distance"
            label={t(m.general.maxEditDistance)}
            options={[1, 2]}
          />
          <SelectField
            name="zero_results.fallback"
            label={t(m.general.fallback)}
            options={(['none', 'popular_in_channel', 'suggested_category'] as const).map(
              (value) => ({ value, label: t(m.fallbacks[value]) }),
            )}
          />
          <NumberField name="zero_results.fallback_limit" label={t(m.general.fallbackLimit)} />
        </div>
      </SettingsSection>
    </SettingsForm>
  );
}

/** The engine of the environment (switching engines is `search_settings.set_engine`, F22.12). */
function EngineCard() {
  const t = useT();
  const api = useSearchApi();
  const { channel } = useSettingsScope();
  const { data } = useSuspenseQuery(searchSettingsQuery(api, null));
  if (channel !== null) return null;
  return (
    <section aria-label={t(m.general.engine)} className="flex flex-col gap-1">
      <h2 className="text-sm font-semibold">{t(m.general.engine)}</h2>
      <p className="text-sm">
        {data.engine === 'built_in'
          ? t(m.general.engineBuiltIn)
          : t(m.general.engineIntegration, { connection: data.integration_connection_id ?? '' })}
      </p>
      <p className="text-muted-fg text-xs">{t(m.general.engineNote)}</p>
    </section>
  );
}

/** One row per locale: its analyzer override and the indexes of that locale. */
function Languages() {
  const t = useT();
  const api = useSearchApi();
  const readOnly = useReadOnly();
  const { dashboard } = useSearchContext();
  const indexes = useQuery(indexesQuery(api));
  const { control } = useFormContext<SettingsValues>();
  const { field } = useController({ control, name: 'analyzer_overrides' });
  const overrides = field.value ?? {};
  const aliases = (indexes.data?.items ?? []).filter((item) => item.kind === 'storefront_products');
  const locales = [
    ...new Set([...dashboard.content_locales, ...aliases.map((item) => item.locale)]),
  ];
  const channelName = (id: string | null) =>
    dashboard.channels.find((item) => item.id === id)?.name ?? id ?? '';
  return (
    <>
      <p className="text-muted-fg text-xs">{t(m.general.analyzerWarning)}</p>
      <table className="w-full text-sm">
        <thead>
          <tr className="text-muted-fg text-left">
            <th className="py-1 font-normal">{t(m.general.locale)}</th>
            <th className="py-1 font-normal">{t(m.general.analyzer)}</th>
            <th className="py-1 font-normal">{t(m.general.indexes)}</th>
          </tr>
        </thead>
        <tbody>
          {locales.map((locale) => {
            const ofLocale = aliases.filter((item) => item.locale === locale);
            return (
              <tr key={locale} className="border-border border-t align-top">
                <td className="num py-2">{locale}</td>
                <td className="w-56 py-2">
                  <Select
                    aria-label={t(m.general.analyzerFor, { locale })}
                    disabled={readOnly}
                    value={overrides[locale] ?? ''}
                    onValueChange={(value) => {
                      const rest = Object.fromEntries(
                        Object.entries(overrides).filter(([key]) => key !== locale),
                      );
                      field.onChange(
                        value === ''
                          ? rest
                          : { ...rest, [locale]: value as (typeof ANALYZER_VALUES)[number] },
                      );
                    }}
                    options={[
                      { value: '', label: t(m.general.analyzerDefault) },
                      ...ANALYZER_VALUES.map((value) => ({ value, label: value })),
                    ]}
                  />
                </td>
                <td className="py-2">
                  {ofLocale.length === 0 ? (
                    <span className="text-muted-fg">{t(m.general.noIndexes)}</span>
                  ) : (
                    <ul className="flex flex-col gap-0.5">
                      {ofLocale.map((item) => (
                        <li key={item.alias} className="flex items-center gap-2">
                          <StatusBadge tone={item.live ? 'ok' : 'neutral'}>
                            {t(m.general.indexSummary, {
                              channel: channelName(item.channel_id),
                              status: t(m.indexStatus[item.live?.status ?? 'building']),
                              count: item.live?.document_count ?? 0,
                            })}
                          </StatusBadge>
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
