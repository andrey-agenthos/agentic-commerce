import { environmentLocaleList } from '@commerce/contracts';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const LIST = environmentLocaleList.output.parse({
  items: [
    ['en', true, 'English', null, true, []],
    ['de-DE', false, 'German (Germany)', null, true, [{ id: 'chn_1', name: 'Bosnia shop' }]],
    ['de-AT', false, 'German (Austria)', 'de-DE', false, []],
  ].map(([locale, isDefault, name, fallback, active, used], sort) => ({
    locale,
    is_default: isDefault,
    display_name: null,
    effective_name: name,
    native_name: name,
    fallback_locale: fallback,
    is_active: active,
    text_direction: 'ltr',
    sort_order: sort,
    used_by_channels: used,
    coverage: null,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
  })),
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const PATH = '/demo/webshop/production/settings/languages';

function render(permissions: string[]) {
  const sent: { method: string; url: string; body: Record<string, unknown> }[] = [];
  const view = renderDashboard(PATH, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/environment-locale')) return undefined;
      if (init?.method && init.method !== 'GET') {
        sent.push({
          method: init.method,
          url,
          body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        if (url.endsWith('/change-default')) {
          const forced = (sent.at(-1)?.body['force'] as boolean | undefined) === true;
          if (!forced) {
            return json(409, {
              errors: [
                {
                  code: 'DEFAULT_LOCALE_COVERAGE_TOO_LOW',
                  message: 'Not enough coverage.',
                  message_key: 'x',
                },
              ],
              request_id: 'r',
              documentation_url: 'd',
            });
          }
          return json(200, {
            bulk_operation_id: null,
            status: 'completed',
            from: 'en',
            to: 'de-DE',
            swapped: {},
          });
        }
        if (init.method === 'PATCH' && url.endsWith('/de-DE')) {
          return json(409, {
            errors: [
              {
                code: 'LOCALE_IN_USE_BY_CHANNEL',
                message: 'A channel still uses this language.',
                message_key: 'x',
              },
            ],
            request_id: 'r',
            documentation_url: 'd',
          });
        }
        return json(200, { ok: true, ...LIST.items[2] });
      }
      return json(200, LIST);
    },
  });
  return { ...view, sent };
}

describe('languages screen (F05 §12.12)', () => {
  it('lists the languages with the default, fallback and channels', async () => {
    render(['settings:read']);
    const row = (await screen.findByText('German (Austria)')).closest('tr') as HTMLElement;
    expect(within(row).getByText('de-DE')).toBeInTheDocument();
    expect(within(row).getByText('Inactive')).toBeInTheDocument();
    const english = screen.getByText('English').closest('tr') as HTMLElement;
    expect(within(english).getByText('Default')).toBeInTheDocument();
    expect(screen.getByText('Bosnia shop')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add language' })).toBeNull();
  });

  it('adds a language with its fallback', async () => {
    const user = userEvent.setup();
    const { sent } = render(['settings:read', 'settings:write']);
    await user.click(await screen.findByRole('button', { name: 'Add language' }));
    await user.type(await screen.findByLabelText('Language tag'), 'fr-FR');
    await user.click(screen.getByRole('combobox', { name: 'Fallback language' }));
    await user.click(await screen.findByRole('option', { name: 'German (Germany) (de-DE)' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await screen.findByText('German (Austria)');
    expect(sent[0]).toMatchObject({
      method: 'POST',
      body: { locale: 'fr-FR', fallback_locale: 'de-DE' },
    });
  });

  it('shows why a language in use cannot be deactivated', async () => {
    const user = userEvent.setup();
    render(['settings:read', 'settings:write']);
    const row = (await screen.findByText('German (Germany)')).closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Deactivate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'A channel still uses this language.',
    );
  });

  it('shows the 403 page without settings:read', async () => {
    render(['orders:read']);
    expect(await screen.findByText(/don't have access/)).toBeInTheDocument();
  });
});

describe('change the default language (F05.14)', () => {
  it('asks twice when the language covers too little, then switches', async () => {
    const user = userEvent.setup();
    const { sent } = render(['settings:read', 'settings:write', 'translations:write']);
    const row = (await screen.findByText('German (Germany)')).closest('tr') as HTMLElement;
    await user.click(within(row).getByRole('button', { name: 'Make default' }));
    await user.click(screen.getByRole('button', { name: 'Change default language' }));
    expect(await screen.findByText(/covers too little/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Switch anyway' }));
    await screen.findByRole('button', { name: 'Add language' });
    expect(sent.map((call) => call.body)).toEqual([{}, { force: true }]);
  });
});
