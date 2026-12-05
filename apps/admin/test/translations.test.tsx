import {
  environmentLocaleList,
  translationCoverage,
  translationGet,
  translationList,
} from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const LOCALES = environmentLocaleList.output.parse({
  items: [
    ['en', true],
    ['pl-PL', false],
  ].map(([locale, isDefault], sort) => ({
    locale,
    is_default: isDefault,
    display_name: null,
    effective_name: locale === 'en' ? 'English' : 'Polish',
    native_name: locale,
    fallback_locale: null,
    is_active: true,
    text_direction: 'ltr',
    sort_order: sort,
    used_by_channels: [],
    coverage: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  })),
});
const COVERAGE = translationCoverage.output.parse({
  items: [
    {
      locale: 'pl-PL',
      entity_type: 'attribute',
      translatable_fields: 10,
      translated_fields: 4,
      outdated_fields: 2,
      draft_fields: 1,
      percent: 40,
    },
    {
      locale: 'pl-PL',
      entity_type: 'store_settings',
      translatable_fields: 4,
      translated_fields: 4,
      outdated_fields: 0,
      draft_fields: 0,
      percent: 100,
    },
  ],
});
const TRANSLATION = {
  entity_type: 'attribute',
  entity_id: 'atr_1',
  locale: 'pl-PL',
  fields: { name: 'Koszula' },
  status: 'published',
  translated_by: 'human',
  outdated: true,
  updated_at: '2026-12-01T10:00:00.000Z',
  updated_by: null,
};
const LIST = translationList.output.parse({
  items: [
    {
      entity_id: 'atr_1',
      display_name: 'T-Shirt',
      admin_url: null,
      source: { name: 'T-Shirt', help_text: null },
      translation: TRANSLATION,
      state: 'outdated',
    },
    {
      entity_id: 'atr_2',
      display_name: 'Colour',
      admin_url: null,
      source: { name: 'Colour', help_text: 'Pick one' },
      translation: null,
      state: 'missing',
    },
  ],
  next_cursor: null,
});
const GET = translationGet.output.parse({
  source: { name: 'T-Shirt', help_text: null },
  source_hash: 'h',
  field_limits: { name: 255, help_text: 500 },
  display_name: 'T-Shirt',
  translations: [TRANSLATION],
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function render(path: string, permissions: string[]) {
  const sent: { url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      if (url.startsWith('/env/api/environment-locale')) return json(200, LOCALES);
      if (!url.startsWith('/env/api/translation')) return undefined;
      const body = init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
      if (url.endsWith('/coverage')) return json(200, COVERAGE);
      if (url.endsWith('/list')) return json(200, LIST);
      if (url.endsWith('/get')) return json(200, GET);
      sent.push({ url, body });
      if (url.endsWith('/publish') || url.endsWith('/mark-up-to-date')) {
        return json(200, { results: [{ index: 0, ok: true }] });
      }
      return json(200, TRANSLATION);
    },
  });
  return { ...view, sent };
}

const BASE = '/demo/webshop/production/translations';

describe('translations dashboard (F05 §12.12)', () => {
  it('shows the coverage matrix with outdated and draft badges', async () => {
    render(BASE, ['translations:read']);
    const row = (await screen.findByText('Attributes')).closest('tr') as HTMLElement;
    expect(within(row).getByText('40%')).toBeInTheDocument();
    expect(within(row).getByText('2 outdated')).toBeInTheDocument();
    expect(within(row).getByText('1 draft')).toBeInTheDocument();
    const settings = screen.getByText('Store settings').closest('tr') as HTMLElement;
    expect(within(settings).getByText('100%')).toBeInTheDocument();
  });

  it('lists entities with their state and marks several up to date', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/attribute?locale=pl-PL`, [
      'translations:read',
      'translations:write',
    ]);
    const outdated = (await screen.findByText('T-Shirt')).closest('tr') as HTMLElement;
    expect(within(outdated).getByText('Outdated')).toBeInTheDocument();
    expect(within(outdated).getByText('1 / 1')).toBeInTheDocument();
    const missing = screen.getByText('Colour').closest('tr') as HTMLElement;
    expect(within(missing).getByText('Missing')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Publish' })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select T-Shirt' }));
    await user.click(screen.getByRole('button', { name: 'Mark as up to date' }));
    expect(await screen.findByText('1 done, 0 failed')).toBeInTheDocument();
    expect(sent[0]?.body).toEqual({
      items: [{ entity_type: 'attribute', entity_id: 'atr_1', locale: 'pl-PL' }],
    });
  });

  it('edits side by side and saves a draft or publishes', async () => {
    const user = userEvent.setup();
    const { sent } = render(`${BASE}/attribute/atr_1?locale=pl-PL`, [
      'translations:read',
      'translations:write',
      'translations:publish',
    ]);
    expect(await screen.findByText(/changed after this translation was saved/)).toBeInTheDocument();
    const field = screen.getByLabelText('Translation of Name');
    expect(field).toHaveValue('Koszula');
    expect(screen.getByText('7 / 255')).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'Koszulka');
    await user.click(screen.getByRole('button', { name: 'Save & publish' }));
    expect(await screen.findByText('Saved')).toBeInTheDocument();
    expect(sent[0]?.body).toMatchObject({
      entity_type: 'attribute',
      entity_id: 'atr_1',
      locale: 'pl-PL',
      status: 'published',
      fields: { name: 'Koszulka', help_text: '' },
      expected_updated_at: '2026-12-01T10:00:00.000Z',
    });
  });

  it('hides publishing from someone without translations:publish', async () => {
    render(`${BASE}/attribute/atr_1?locale=pl-PL`, ['translations:read', 'translations:write']);
    await screen.findByRole('button', { name: 'Save draft' });
    expect(screen.queryByRole('button', { name: 'Save & publish' })).toBeNull();
  });
});
