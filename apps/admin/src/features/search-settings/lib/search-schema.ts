import { z } from 'zod';

export const SEARCH_TABS = [
  'general',
  'fields',
  'facets',
  'synonyms',
  'redirects',
  'rules',
  'index',
] as const;
export type SearchTab = (typeof SEARCH_TABS)[number];

/** URL state of `/settings/search`: the tab, the channel scope and the list filters. */
export const searchSettingsSearchSchema = z.object({
  tab: z.enum(SEARCH_TABS).catch('general'),
  channel: z.string().min(1).optional().catch(undefined),
  q: z.string().min(1).optional().catch(undefined),
  locale: z.string().min(1).optional().catch(undefined),
  type: z.string().min(1).optional().catch(undefined),
  status: z.string().min(1).optional().catch(undefined),
  trigger: z.string().min(1).optional().catch(undefined),
  live: z.boolean().optional().catch(undefined),
});
export type SearchSettingsSearch = z.infer<typeof searchSettingsSearchSchema>;

/** Props of a list tab: its URL filters and a way to change them. */
export type ListTabProps = {
  search: SearchSettingsSearch;
  setSearch: (patch: Partial<SearchSettingsSearch>) => void;
};
