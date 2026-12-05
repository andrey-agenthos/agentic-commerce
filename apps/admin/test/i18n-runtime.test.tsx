import type { Manifest } from '@commerce/messages/catalog';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  I18nProvider,
  I18nRuntime,
  LanguageSync,
  defineMessage,
  useFormat,
  useI18n,
  useNamespaces,
  useT,
  type BootstrapSource,
  type CatalogSource,
} from '../src/shared/i18n';

const save = defineMessage({ key: 'shell.save', source: 'Save' });
const count = defineMessage({
  key: 'orders.count',
  source: '{count, plural, one {# order} other {# orders}}',
});
const unknown = defineMessage({ key: 'orders.not_in_catalog', source: 'Not translated' });

const CATALOGS: Record<string, Record<string, string>> = {
  'pl/shell': { 'shell.save': 'Zapisz' },
  'pl/orders': {
    'orders.count':
      '{count, plural, one {# zamówienie} few {# zamówienia} many {# zamówień} other {# zamówienia}}',
  },
  'ar-XB/shell': {},
};

function source(overrides: Partial<CatalogSource> = {}): CatalogSource {
  return {
    manifest: (url) => {
      const locale = url.split('/').at(-2) ?? 'en';
      const namespaces = Object.fromEntries(
        Object.keys(CATALOGS)
          .filter((key) => key.startsWith(`${locale}/`))
          .map((key) => [
            key.split('/')[1] ?? '',
            {
              url: `https://cdn.test/${key}.json`,
              hash: 'h',
              revision: 1,
              message_count: 1,
              translated_count: 1,
            },
          ]),
      );
      return Promise.resolve({
        version: '1.0.0',
        locale,
        revision: 1,
        direction: 'ltr',
        fallback_chain: [],
        namespaces,
      } satisfies Manifest);
    },
    namespace: (url) => {
      const key = url.replace('https://cdn.test/', '').replace('.json', '');
      const messages = CATALOGS[key];
      return messages ? Promise.resolve(messages) : Promise.reject(new Error(`404 ${url}`));
    },
    ...overrides,
  };
}

const bootstrap = (over: Partial<BootstrapSource> = {}): BootstrapSource => ({
  ui_language: 'pl',
  formatting_locale: 'pl-PL',
  timezone: null,
  numbering_system: null,
  direction: 'ltr',
  platform_version: '1.0.0',
  manifest_url: 'https://cdn.test/i18n/1.0.0/pl/manifest.json',
  overrides: null,
  fallback_chain: [],
  ...over,
});

function Probe() {
  const t = useT();
  return (
    <p>
      {t(save)} | {t(count, { count: 5 })} | {t(unknown)}
    </p>
  );
}

function withRuntime(runtime: I18nRuntime, node: ReactNode = <Probe />) {
  return render(<I18nProvider runtime={runtime}>{node}</I18nProvider>);
}

describe('English without a runtime', () => {
  it('renders the compiled-in sources', () => {
    render(
      <I18nProvider>
        <Probe />
      </I18nProvider>,
    );
    expect(screen.getByText('Save | 5 orders | Not translated')).toBeInTheDocument();
  });
});

describe('catalog loading and fallback (AC-F26-01)', () => {
  it('renders the language of the catalog, lazy namespaces on demand, English for the rest', async () => {
    const runtime = new I18nRuntime({ source: source() });
    withRuntime(runtime);
    await act(() => runtime.apply(bootstrap()));
    // orders is a route namespace: not loaded yet, so its text is English.
    expect(screen.getByText('Zapisz | 5 orders | Not translated')).toBeInTheDocument();
    await act(() => runtime.ensureNamespaces(['orders']));
    expect(screen.getByText('Zapisz | 5 zamówień | Not translated')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('pl');
    expect(document.documentElement.dir).toBe('ltr');
  });

  it('keeps English texts when a namespace does not load, and never shows a raw key', async () => {
    const failing = source({ namespace: () => Promise.reject(new Error('offline')) });
    const runtime = new I18nRuntime({ source: failing });
    withRuntime(runtime);
    await act(() => runtime.apply(bootstrap()));
    expect(screen.getByText('Save | 5 orders | Not translated')).toBeInTheDocument();
    expect(document.documentElement.lang).toBe('pl');
  });

  it('loads the namespaces of a screen with useNamespaces', async () => {
    const runtime = new I18nRuntime({ source: source() });
    function Screen() {
      useNamespaces(['orders']);
      return <Probe />;
    }
    withRuntime(runtime, <Screen />);
    await act(() => runtime.apply(bootstrap()));
    await waitFor(() => {
      expect(screen.getByText('Zapisz | 5 zamówień | Not translated')).toBeInTheDocument();
    });
  });

  it('reports a missing key for a sample of the cases (BR-F26-21)', async () => {
    const onMissingKey = vi.fn();
    const runtime = new I18nRuntime({ source: source(), onMissingKey, random: () => 0 });
    withRuntime(runtime);
    await act(() => runtime.apply(bootstrap()));
    expect(onMissingKey).toHaveBeenCalledWith('orders.not_in_catalog', 'pl');
    const quiet = vi.fn();
    const sampled = new I18nRuntime({ source: source(), onMissingKey: quiet, random: () => 0.5 });
    withRuntime(sampled);
    await act(() => sampled.apply(bootstrap()));
    expect(quiet).not.toHaveBeenCalled();
  });
});

describe('formats (AC-F26-02)', () => {
  it('shows money and dates in the formatting locale and parses input back to canonical', async () => {
    const runtime = new I18nRuntime({ source: source() });
    function Order() {
      const format = useFormat();
      return (
        <div>
          <span data-testid="total">{format.money('1249.5', 'EUR')}</span>
          <span data-testid="placed">{format.dateTime('2026-12-02T14:05:00Z')}</span>
          <span data-testid="parsed">{format.parseDecimal('1249,5')}</span>
        </div>
      );
    }
    withRuntime(runtime, <Order />);
    // UI in English, formats of de-DE, store time zone Europe/Warsaw.
    await act(() =>
      runtime.apply(
        bootstrap({
          ui_language: 'en',
          formatting_locale: 'de-DE',
          timezone: 'Europe/Warsaw',
          manifest_url: null,
        }),
      ),
    );
    expect(screen.getByTestId('total').textContent.replaceAll(/\s/g, ' ')).toBe('1.249,50 €');
    expect(screen.getByTestId('placed').textContent).toBe('02.12.2026, 15:05');
    expect(screen.getByTestId('parsed')).toHaveTextContent('1249.5');
  });
});

describe('language switch without reload (AC-F26-03)', () => {
  it('re-renders in the new language and keeps the unsaved form state', async () => {
    const user = userEvent.setup();
    const runtime = new I18nRuntime({ source: source() });
    let mounts = 0;
    function ProductForm() {
      const t = useT();
      const [name, setName] = useState('');
      useState(() => {
        mounts += 1;
        return null;
      });
      return (
        <form>
          <input
            aria-label="name"
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
          <button type="button">{t(save)}</button>
        </form>
      );
    }
    withRuntime(runtime, <ProductForm />);
    await act(() => runtime.apply(bootstrap({ ui_language: 'en', manifest_url: null })));
    await user.type(screen.getByLabelText('name'), 'Blue shirt');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();

    const started = performance.now();
    await act(() => runtime.apply(bootstrap()));
    expect(performance.now() - started).toBeLessThan(500);
    expect(screen.getByRole('button', { name: 'Zapisz' })).toBeInTheDocument();
    expect(screen.getByLabelText('name')).toHaveValue('Blue shirt');
    expect(mounts).toBe(1);
  });

  it('keeps the previous language when the new catalog cannot be fetched', async () => {
    const runtime = new I18nRuntime({
      source: source({ manifest: () => Promise.reject(new Error('down')) }),
    });
    withRuntime(runtime);
    await expect(runtime.apply(bootstrap())).rejects.toThrow('down');
    expect(runtime.getSnapshot().language).toBe('en');
  });

  it('lets the latest switch win when two overlap', async () => {
    let release: () => void = () => undefined;
    const slow: CatalogSource = {
      ...source(),
      manifest: async (url) => {
        if (url.includes('/pl/')) await new Promise<void>((resolve) => (release = resolve));
        return source().manifest(url);
      },
    };
    const runtime = new I18nRuntime({ source: slow });
    const first = runtime.apply(bootstrap());
    await runtime.apply(bootstrap({ ui_language: 'en', manifest_url: null }));
    release();
    await first;
    expect(runtime.getSnapshot().language).toBe('en');
  });
});

describe('pseudo-locales', () => {
  it('shows uncatalogued English as accented, padded text in en-XA', async () => {
    const runtime = new I18nRuntime({ source: source() });
    withRuntime(runtime);
    await act(() =>
      runtime.apply(
        bootstrap({ ui_language: 'en-XA', formatting_locale: 'en', manifest_url: null }),
      ),
    );
    const text = document.body.textContent;
    expect(text).toContain('［');
    expect(text).toContain('áṽé');
    expect(text).toMatch(/～|~/);
  });

  it('sets rtl direction for ar-XB', async () => {
    const runtime = new I18nRuntime({ source: source() });
    withRuntime(runtime);
    await act(() =>
      runtime.apply(
        bootstrap({
          ui_language: 'ar-XB',
          direction: 'rtl',
          manifest_url: null,
        }),
      ),
    );
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar-XB');
    await act(() => runtime.apply(bootstrap({ ui_language: 'en', manifest_url: null })));
    expect(document.documentElement.dir).toBe('ltr');
  });
});

describe('overrides and debug mode', () => {
  it('serves an override over the catalog and keeps it across a language switch (AC-F26-06)', async () => {
    const runtime = new I18nRuntime({ source: source() });
    withRuntime(runtime);
    await act(() => runtime.apply(bootstrap()));
    act(() => {
      runtime.setOverrides({ 'shell.save': 'Zachowaj' });
    });
    expect(screen.getByText(/^Zachowaj/)).toBeInTheDocument();
    expect(runtime.originOf('shell.save')).toBe('override');
    expect(runtime.originOf('orders.not_in_catalog')).toBe('english');
    await act(() => runtime.apply(bootstrap({ ui_language: 'en', manifest_url: null })));
    expect(screen.getByText(/^Zachowaj/)).toBeInTheDocument();
  });

  it('shows keys in debug mode only where it is allowed', () => {
    const allowed = new I18nRuntime({ source: source(), allowDebug: true });
    withRuntime(allowed);
    act(() => {
      allowed.setDebug(true);
    });
    expect(screen.getByText(/⟦shell\.save⟧ Save/)).toBeInTheDocument();
    const production = new I18nRuntime({ source: source() });
    production.setDebug(true);
    expect(production.getSnapshot().debug).toBe(false);
  });
});

describe('LanguageSync', () => {
  it('applies the language that ui_i18n.bootstrap resolves', async () => {
    const runtime = new I18nRuntime({ source: source() });
    const queryClient = new QueryClient();
    const fetchStub = vi.fn((input: RequestInfo | URL) => {
      expect(input instanceof Request ? input.url : input.toString()).toContain(
        '/ui-i18n/bootstrap',
      );
      return Promise.resolve(
        new Response(JSON.stringify({ ...bootstrap(), ui_language: 'pl' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    });
    function Who() {
      return <p>{useI18n().language}</p>;
    }
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider runtime={runtime}>
          <LanguageSync api={{ baseUrl: '', fetch: fetchStub }} environmentId="env_1" />
          <Who />
          <Probe />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText(/^Zapisz/)).toBeInTheDocument();
    });
    expect(screen.getByText('pl')).toBeInTheDocument();
  });

  it('stays English when the bootstrap call fails', async () => {
    const runtime = new I18nRuntime({ source: source() });
    const queryClient = new QueryClient();
    const fetchStub = vi.fn(() => Promise.resolve(new Response('{}', { status: 401 })));
    render(
      <QueryClientProvider client={queryClient}>
        <I18nProvider runtime={runtime}>
          <LanguageSync api={{ baseUrl: '', fetch: fetchStub }} environmentId="env_1" />
          <Probe />
        </I18nProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => {
      expect(fetchStub).toHaveBeenCalled();
    });
    expect(screen.getByText('Save | 5 orders | Not translated')).toBeInTheDocument();
  });
});
