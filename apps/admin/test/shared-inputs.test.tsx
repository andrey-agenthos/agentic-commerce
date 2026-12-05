import { QueryClient } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it, vi } from 'vitest';
import {
  ASSET_SOURCES,
  ASSET_VISIBILITIES,
  LICENSE_STATUSES,
  LICENSE_TYPES,
  SCAN_STATUSES,
} from '@commerce/contracts';
import { Providers } from '../src/app/providers';
import {
  AddressForm,
  AssetPicker,
  DateTimeInput,
  EntityPicker,
  MoneyInput,
  RichTextEditor,
  addressFieldOrder,
  assetProblem,
  instantFromWallTime,
  isAllowedLink,
  padMoney,
  parseMoney,
  wallTimeInZone,
  type PickerOption,
} from '../src/shared/inputs';
import { violations } from './lib/axe';

function urlOf(input: string | URL | Request): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
}

function renderWith(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

describe('money parsing', () => {
  const options = { separator: ',', decimals: 2, allowNegative: false };
  it('reads the locale separator into a canonical string', () => {
    expect(parseMoney('12,5', options)).toEqual({ ok: true, canonical: '12.5' });
    expect(parseMoney('007', options)).toEqual({ ok: true, canonical: '7' });
    expect(parseMoney('', options)).toEqual({ ok: true, canonical: '' });
  });
  it('rejects extra decimals, junk and negatives', () => {
    expect(parseMoney('1,234', options).ok).toBe(false);
    expect(parseMoney('1a', options).ok).toBe(false);
    expect(parseMoney('-1', options).ok).toBe(false);
    expect(parseMoney('-1', { ...options, allowNegative: true }).ok).toBe(true);
  });
  it('pads to the currency decimals', () => {
    expect(padMoney('12.5', 2)).toBe('12.50');
    expect(padMoney('12', 0)).toBe('12');
  });
});

describe('MoneyInput', () => {
  function Host({ taxMode }: { taxMode?: 'gross' | 'net' }) {
    const [value, setValue] = useState('');
    return (
      <>
        <MoneyInput
          aria-label="Price"
          value={value}
          onChange={setValue}
          currency={{ code: 'BAM', symbol: 'KM', decimals: 2 }}
          {...(taxMode ? { taxMode } : {})}
        />
        <output>{value}</output>
      </>
    );
  }
  it('limits decimals, pads on blur and shows the tax hint', async () => {
    const user = userEvent.setup();
    const { container } = renderWith(<Host taxMode="gross" />);
    const input = screen.getByRole('textbox', { name: 'Price' });
    await user.type(input, '12.345');
    expect(input).toHaveValue('12.34');
    await user.clear(input);
    await user.type(input, '7.5');
    await user.tab();
    expect(input).toHaveValue('7.50');
    expect(screen.getByText('incl. VAT')).toBeInTheDocument();
    expect(await violations(container)).toEqual([]);
  });
});

describe('EntityPicker', () => {
  const rows: PickerOption[] = [
    { id: 'p1', label: 'Red shirt', secondary: 'SKU-1' },
    { id: 'p2', label: 'Red hat', secondary: 'SKU-2' },
  ];
  function Host({
    search,
    onCreate,
  }: {
    search: () => Promise<PickerOption[]>;
    onCreate?: (q: string) => void;
  }) {
    const [value, setValue] = useState<PickerOption[]>([]);
    return (
      <EntityPicker
        label="Products"
        multiple
        value={value}
        onChange={setValue}
        search={search}
        queryKey={['products']}
        debounceMs={10}
        {...(onCreate ? { onCreate } : {})}
      />
    );
  }
  it('searches after typing, picks with the keyboard and shows chips', async () => {
    const user = userEvent.setup();
    const search = vi.fn(() => Promise.resolve(rows));
    const { container } = renderWith(<Host search={search} />);
    await user.type(screen.getByRole('combobox', { name: 'Products' }), 're');
    expect(await screen.findByRole('option', { name: /Red shirt/ })).toBeInTheDocument();
    expect(search).toHaveBeenCalledWith('re', expect.anything());
    expect(await violations(container)).toEqual([]);
    await user.keyboard('{ArrowDown}{Enter}');
    expect(screen.getByRole('button', { name: 'Remove Red hat' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Red hat/ })).not.toBeInTheDocument();
  });
  it('offers inline create', async () => {
    const user = userEvent.setup();
    const onCreate = vi.fn();
    renderWith(<Host search={() => Promise.resolve([])} onCreate={onCreate} />);
    await user.type(screen.getByRole('combobox', { name: 'Products' }), 'blue');
    await user.click(await screen.findByRole('option', { name: /Create/ }));
    expect(onCreate).toHaveBeenCalledWith('blue');
  });
});

describe('date and time', () => {
  it('converts wall time in a zone, across daylight saving', () => {
    const instant = instantFromWallTime('2026-07-01T12:00', 'Europe/Sarajevo');
    expect(instant?.toISOString()).toBe('2026-07-01T10:00:00.000Z');
    expect(wallTimeInZone(new Date('2026-01-01T10:00:00Z'), 'Europe/Sarajevo')).toBe(
      '2026-01-01T11:00',
    );
    expect(instantFromWallTime('nonsense', 'UTC')).toBeNull();
  });
  it('types ISO, applies presets in the store zone and names the zone', async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    const { container } = renderWith(
      <DateTimeInput
        mode="date"
        value=""
        onChange={onChange}
        timeZone="Pacific/Auckland"
        label="Start"
        presets
        now={new Date('2026-03-01T20:00:00Z')}
      />,
    );
    expect(screen.getByText('Time zone: Pacific/Auckland')).toBeInTheDocument();
    // 20:00 UTC is already the next day in Auckland.
    await user.click(screen.getByRole('button', { name: 'Today' }));
    expect(onChange).toHaveBeenLastCalledWith('2026-03-02');
    await user.type(screen.getByRole('textbox', { name: 'Start' }), '2026-13-45');
    expect(screen.getByRole('alert')).toHaveTextContent('2026-01-31');
    expect(await violations(container)).toEqual([]);
  });
});

describe('address', () => {
  it('orders fields by the country format', () => {
    const order = addressFieldOrder({
      address_format: '%N%n%O%n%A%n%Z %C',
      required_fields: ['first_name', 'city'],
      requires_subdivision: false,
    });
    expect(order).toEqual([
      'first_name',
      'last_name',
      'company_name',
      'street_address_1',
      'street_address_2',
      'postal_code',
      'city',
      'phone',
    ]);
  });
  const country = {
    code: 'PL',
    alpha3: 'POL',
    numeric_code: '616',
    name: 'Poland',
    continent: 'EU',
    is_eu_member: true,
    is_eu_vat_territory: true,
    vat_excluded_subdivisions: [],
    vat_prefix: 'PL',
    default_currency: 'PLN',
    phone_prefix: '48',
    address_format: '%N%n%O%n%A%n%Z %C',
    address_latin_format: null,
    required_fields: ['first_name', 'street_address_1', 'city', 'postal_code'],
    uppercase_fields: [],
    postal_code_regex: '^\\d{2}-\\d{3}$',
    postal_code_examples: ['00-001'],
    postal_code_normalization: {},
    postal_code_label: 'Postal code',
    subdivision_label: 'Voivodeship',
    city_label: 'City',
    requires_postal_code: true,
    requires_subdivision: false,
    is_active: true,
    data_version: '1',
    subdivisions: [],
  };
  it('labels per country, checks postal code on blur and validates on the last field', async () => {
    const user = userEvent.setup();
    const seen: string[] = [];
    const fetchStub = vi.fn((url: string | URL | Request) => {
      const text = urlOf(url);
      seen.push(text);
      const body = text.includes('/country/PL')
        ? country
        : text.includes('/address/validate')
          ? {
              valid: true,
              normalized: { country: 'PL', postal_code: '00-001', city: 'Warszawa' },
              errors: [],
            }
          : { items: [country] };
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
    function Host() {
      const [value, setValue] = useState<Parameters<typeof AddressForm>[0]['value']>({
        country: 'PL',
      });
      return (
        <AddressForm api={{ baseUrl: '', fetch: fetchStub }} value={value} onChange={setValue} />
      );
    }
    const { container } = renderWith(<Host />);
    const postal = await screen.findByLabelText(/Postal code/);
    await user.type(postal, '1234');
    await user.tab();
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Postal code should look like 00-001',
    );
    expect(await violations(container)).toEqual([]);
    await user.clear(postal);
    await user.type(postal, '00-001');
    await user.type(screen.getByLabelText(/Phone/), '123');
    await user.tab();
    await waitFor(() => {
      expect(seen.some((url) => url.includes('/address/validate'))).toBe(true);
    });
  });
});

describe('asset picker rules', () => {
  const asset = { kind: 'image', width: 300 } as never;
  it('enforces kind and minimum width', () => {
    expect(assetProblem(asset, { minWidth: 400 })).toBe('width');
    expect(assetProblem(asset, { acceptKinds: ['video'] })).toBe('kind');
    expect(assetProblem(asset, { minWidth: 200, acceptKinds: ['image'] })).toBeNull();
  });
  it('lists, selects and confirms', async () => {
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    const item = (id: string, name: string, width: number) => ({
      id: `ast_${id.padEnd(22, '0')}`,
      kind: 'image',
      status: 'ready',
      visibility: ASSET_VISIBILITIES[0],
      name,
      seo_filename: name,
      original_filename: name,
      extension: 'png',
      mime_type: 'image/png',
      bytes: 10,
      checksum_sha256: null,
      version_number: 1,
      delivery_rev: 1,
      width,
      height: 100,
      orientation: 'landscape',
      has_alpha: null,
      is_animated: null,
      frame_count: null,
      duration_ms: null,
      frame_rate: null,
      has_audio_track: null,
      page_count: null,
      dominant_colors: null,
      placeholder: { blurhash: null, lqip_data_uri: null },
      focal_point: null,
      default_crop: null,
      rotation: 0,
      alt: null,
      title: null,
      caption: null,
      description: null,
      alt_source: null,
      ai_alt_suggestion: null,
      ai_labels: [],
      tags: [],
      folder: null,
      source: ASSET_SOURCES[0],
      source_url: null,
      license: {
        type: LICENSE_TYPES[0],
        credit: null,
        copyright_holder: null,
        url: null,
        expires_on: null,
        status: LICENSE_STATUSES[0],
        notes: null,
      },
      usage_count: 2,
      last_used_at: null,
      scan_status: SCAN_STATUSES[0],
      failure_code: null,
      failure_message: null,
      external: null,
      media_details: {},
      exif: null,
      metadata_stripped: false,
      external_reference: null,
      uploaded_at: null,
      ready_at: null,
      deleted_at: null,
      created_at: '2026-01-01T00:00:00.000Z',
      updated_at: '2026-01-01T00:00:00.000Z',
      version: 1,
      metadata: {},
      private_metadata: {},
    });
    const fetchStub = vi.fn((url: string | URL | Request) => {
      const body =
        urlOf(url).includes('asset-folder') || urlOf(url).includes('asset_folder')
          ? {
              items: [],
              page_info: {
                has_next_page: false,
                has_previous_page: false,
                start_cursor: null,
                end_cursor: null,
              },
            }
          : {
              items: [item('1', 'big.png', 800), item('2', 'small.png', 100)],
              page_info: {
                has_next_page: false,
                has_previous_page: false,
                start_cursor: null,
                end_cursor: null,
              },
            };
      return Promise.resolve(new Response(JSON.stringify(body)));
    });
    renderWith(
      <AssetPicker
        api={{ baseUrl: '', fetch: fetchStub }}
        open
        onOpenChange={() => undefined}
        onConfirm={onConfirm}
        minWidth={400}
      />,
    );
    await user.click(await screen.findByRole('button', { name: /small.png/ }));
    expect(screen.getByRole('status')).toHaveTextContent('at least 400 px');
    await user.click(screen.getByRole('button', { name: /big.png/ }));
    await user.click(screen.getByRole('button', { name: 'Choose 1 asset' }));
    expect(onConfirm).toHaveBeenCalledWith(
      [expect.objectContaining({ id: `ast_${'1'.padEnd(22, '0')}` })],
      {},
    );
    expect(await violations(document.body)).toEqual([]);
  });
});

describe('rich text', () => {
  it('only allows safe link schemes', () => {
    expect(isAllowedLink('https://example.com')).toBe(true);
    expect(isAllowedLink('mailto:a@b.co')).toBe(true);
    expect(isAllowedLink('javascript:alert(1)')).toBe(false);
    expect(isAllowedLink('nonsense')).toBe(false);
  });
  it('renders a labelled editor with a toolbar and counts blocks', async () => {
    const onChange = vi.fn();
    const { container } = renderWith(
      <RichTextEditor
        label="Description"
        value={{
          type: 'doc',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
        }}
        onChange={onChange}
        maxBytes={5000}
      />,
    );
    expect(await screen.findByRole('textbox', { name: 'Description' })).toHaveTextContent('Hello');
    expect(screen.getByRole('toolbar', { name: 'Formatting' })).toBeInTheDocument();
    expect(screen.getByText('1 block')).toBeInTheDocument();
    const bold = screen.getByRole('button', { name: 'Bold' });
    expect(bold).toHaveAttribute('aria-pressed', 'false');
    expect(await violations(container)).toEqual([]);
  });
  it('is read-only without a toolbar', async () => {
    renderWith(<RichTextEditor label="Body" readOnly value={null} />);
    await screen.findByRole('textbox', { name: 'Body' });
    expect(screen.queryByRole('toolbar')).not.toBeInTheDocument();
  });
});
