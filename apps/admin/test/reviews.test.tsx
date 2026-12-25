import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const BASE = '/demo/webshop/production';
const API = '/env/api';
const ALL_PERMISSIONS = [
  'reviews:read',
  'reviews:moderate',
  'reviews:write',
  'reviews:delete',
  'reviews:configure',
];

const PAGE_INFO = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

const REVIEW = {
  id: 'rev_1',
  product_id: 'prd_1',
  product: { id: 'prd_1', name: 'Klupa Pro', slug: 'klupa-pro', thumbnail: null },
  variant: { id: 'var_1', name: 'Crna' },
  rating: 2,
  title: 'Loša kvaliteta',
  body: 'Raspalo se nakon sedmice, pišite na www.example.com',
  locale: 'bs',
  author_name: 'Amra K.',
  author_location: null,
  is_verified_purchase: false,
  is_incentivized: false,
  is_featured: false,
  media: [],
  helpful_count: 0,
  not_helpful_count: 0,
  my_vote: null,
  reply: null,
  published_at: null,
  edited_at: null,
  status: 'pending',
  customer_id: 'cus_1',
  author_email: 'amra@example.ba',
  order_line_id: null,
  channel_id: null,
  moderation_reason: 'low_rating_review',
  moderation_note: null,
  auto_moderation: {
    profanity: { matched: ['glupo'] },
    spam_score: 0.3,
    signals: ['url'],
    external: null,
    decision: 'pending',
    rules_evaluated: [
      { field: 'is_verified_purchase', op: 'eq', passed: false },
      { field: 'rating', op: 'gte', passed: false },
    ],
  },
  moderated_at: null,
  report_count: 1,
  source: 'storefront',
  created_at: '2026-12-20T10:00:00.000Z',
  updated_at: '2026-12-20T10:00:00.000Z',
  version: 1,
};

const REPORT = {
  id: 'rrp_1',
  review_id: 'rev_1',
  review: {
    rating: 2,
    title: 'Loša kvaliteta',
    excerpt: 'Raspalo se nakon sedmice…',
    status: 'pending',
    product_name: 'Klupa Pro',
  },
  reason: 'spam',
  comment: 'Reklama',
  status: 'open',
  customer_id: null,
  resolved_at: null,
  created_at: '2026-12-21T10:00:00.000Z',
};

const CATEGORY = {
  id: 'cat_1',
  name: 'Klupe',
  slug: 'klupe',
  slug_path: 'klupe',
  depth: 0,
  sort_order: 0,
  parent: null,
  ancestors: [],
  description: null,
  background_image: null,
  icon: null,
  effective_visibility: true,
  default_sort: null,
  effective_default_sort: 'best_selling',
  facet_config: { mode: 'inherit', facets: [], hidden: [] },
  layout_key: null,
  seo: {
    title: null,
    description: null,
    keywords: [],
    og_image_asset_id: null,
    canonical_url: null,
    noindex: false,
    structured_data_overrides: null,
  },
  pins_count: 0,
  external_reference: null,
  translations: [],
  metadata: {},
  private_metadata: {},
  created_at: '2026-01-01T00:00:00.000Z',
  is_visible: true,
  children_count: 0,
  product_count_direct: 4,
  product_count_total: 4,
  version: 1,
  updated_at: '2026-01-01T00:00:00.000Z',
};

const SETTINGS = {
  reviews_enabled: true,
  allow_guest_reviews: false,
  require_verified_purchase: false,
  verified_requires_fulfillment: true,
  verified_excludes_refunded: true,
  min_body_length: 0,
  max_body_length: 5000,
  require_title: false,
  allow_media: true,
  max_images: 5,
  allow_video: false,
  max_video_seconds: 60,
  auto_publish_mode: 'rules',
  auto_publish_rules: {
    publish_if: {
      match: 'all',
      conditions: [
        { field: 'is_verified_purchase', op: 'eq', value: true },
        { field: 'rating', op: 'gte', value: 4 },
      ],
    },
    always_hold_if_author_flagged: true,
  },
  profanity_filter_enabled: true,
  profanity_custom_words: ['glupo'],
  profanity_allow_words: [],
  profanity_action: 'hold',
  spam_filter_enabled: true,
  spam_hold_threshold: 0.5,
  spam_reject_threshold: 0.9,
  external_moderation_enabled: false,
  report_auto_hide_threshold: 3,
  allow_author_edit: true,
  edit_window_days: 30,
  request_enabled: false,
  request_delay_days: 7,
  request_fallback_days_after_fulfilled: 14,
  request_token_ttl_days: 60,
  request_max_products: 5,
  structured_data_enabled: true,
  structured_data_min_reviews: 1,
  structured_data_max_reviews: 5,
  display_name_format: 'first_name_last_initial',
  bayesian_prior_weight: 10,
  updated_at: null,
  version: 3,
};

type Call = { url: string; method: string; body: unknown };

function render(
  path: string,
  permissions: string[] = ALL_PERMISSIONS,
  calls: Call[] = [],
  autoModeration: Record<string, unknown> = {},
) {
  return renderDashboard(`${BASE}/reviews${path}`, {
    permissions,
    handle: (url, init) => {
      if (url.startsWith(`${API}/category`)) {
        return json(200, {
          items: [CATEGORY],
          page_info: PAGE_INFO,
        });
      }
      if (!url.startsWith(`${API}/review`)) return undefined;
      const method = init?.method ?? 'GET';
      calls.push({
        url,
        method,
        body: typeof init?.body === 'string' ? (JSON.parse(init.body) as unknown) : null,
      });
      if (url.startsWith(`${API}/review-settings/preview-auto-publish`)) {
        return json(200, {
          days: 30,
          total: 50,
          published: 41,
          pending: 8,
          rejected: 1,
          truncated: false,
          changed: 5,
        });
      }
      if (url.startsWith(`${API}/review-settings`)) {
        return method === 'PATCH' ? json(200, { ...SETTINGS, version: 4 }) : json(200, SETTINGS);
      }
      if (url.startsWith(`${API}/review-report`)) {
        return json(200, { items: [REPORT], page_info: PAGE_INFO });
      }
      if (url.startsWith(`${API}/review/report-resolve`)) {
        return json(200, { items: [{ ...REPORT, status: 'dismissed' }] });
      }
      if (url.startsWith(`${API}/review/bulk-moderate`)) {
        return json(200, { updated: 1, errors: [] });
      }
      if (url.includes('/moderate')) {
        return json(200, { ...REVIEW, status: 'published' });
      }
      if (url.startsWith(`${API}/review/rev_1`)) {
        return json(200, {
          ...REVIEW,
          auto_moderation: { ...REVIEW.auto_moderation, ...autoModeration },
          reports: [REPORT],
          order: { id: 'ord_1', number: '1042' },
          author_stats: { reviews: 3, published: 1 },
        });
      }
      return json(200, { items: [REVIEW], page_info: PAGE_INFO });
    },
  });
}

describe('reviews dashboard (F14 §12.6–12.10)', () => {
  it('shows a pending review with why it was held and approves it', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    const explanation = await screen.findByTestId('review-explanation');
    expect(within(explanation).getByText('Held because: Low rating')).toBeTruthy();
    expect(within(explanation).getByText('Blocked words: glupo')).toBeTruthy();
    expect(within(explanation).getByText('Spam score 0.30: contains a URL')).toBeTruthy();
    expect(within(explanation).getByText('Held because: rating 2 is not at least 4')).toBeTruthy();
    expect(
      within(explanation).getByText('Held because: Verified purchase is true not met'),
    ).toBeTruthy();
    expect(screen.getByText('Reklama')).toBeTruthy();
    expect(calls.find((call) => call.url.startsWith(`${API}/review?`))?.url).toContain(
      'status=pending',
    );

    await userEvent.click(screen.getByRole('button', { name: 'Approve' }));
    await waitFor(() => {
      const call = calls.find((entry) => entry.url.includes('/moderate'));
      expect(call?.url).toBe(`${API}/review/rev_1/moderate`);
      expect(call?.body).toEqual({ action: 'approve' });
    });
  });

  it.each([
    [
      { verdict: 'reject', reason: 'Offensive', scores: {}, error: null },
      'Moderation app: reject (Offensive)',
    ],
    [{ verdict: 'hold', reason: null, scores: {}, error: null }, 'Moderation app: hold for review'],
    [
      { verdict: 'hold', reason: null, scores: {}, error: 'no_app' },
      'Held: no moderation app is installed. Install one or turn off the external moderation app in Settings.',
    ],
    [
      { verdict: 'hold', reason: null, scores: {}, error: 'timeout' },
      'Held: the moderation app did not answer.',
    ],
  ])('explains the moderation app %o (§8.13)', async (external, text) => {
    render('', ALL_PERMISSIONS, [], { external });
    const explanation = await screen.findByTestId('review-explanation');
    expect(within(explanation).getByText(text)).toBeTruthy();
  });

  it('moderates from the keyboard: A approves, J opens the next review (§12.6)', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    await screen.findByTestId('review-explanation');
    expect(screen.getByTestId('review-shortcuts').textContent).toContain('A approve');
    await userEvent.keyboard('a');
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/moderate'))?.body).toEqual({
        action: 'approve',
      });
    });
  });

  it('opens the audit history of the review in the panel', async () => {
    const urls: string[] = [];
    renderDashboard(`${BASE}/reviews?tab=all&review=rev_1`, {
      permissions: ALL_PERMISSIONS,
      handle: (url) => {
        if (url.startsWith('/org/api/audit-log')) {
          urls.push(url);
          return json(200, { items: [], page_info: PAGE_INFO });
        }
        if (url.startsWith(`${API}/review/rev_1`)) {
          return json(200, {
            ...REVIEW,
            reports: [],
            order: null,
            author_stats: { reviews: 1, published: 0 },
          });
        }
        if (url.startsWith(`${API}/review`))
          return json(200, { items: [REVIEW], page_info: PAGE_INFO });
        return undefined;
      },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Show history' }));
    expect(await screen.findByText('No changes recorded yet.')).toBeTruthy();
    expect(urls[0]).toContain('resource_type=product_review');
    expect(urls[0]).toContain('resource_id=rev_1');
  });

  it('rejects with a reason, a note and the author notified', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    await screen.findByTestId('review-explanation');
    await userEvent.click(screen.getByRole('button', { name: 'Reject' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('combobox', { name: 'Reason' }));
    await userEvent.click(await screen.findByRole('option', { name: 'Off topic' }));
    await userEvent.type(
      within(dialog).getByLabelText('Note for staff (optional)'),
      'Nije o proizvodu',
    );
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/moderate'))?.body).toEqual({
        action: 'reject',
        reason: 'off_topic',
        note: 'Nije o proizvodu',
        notify_author: true,
      });
    });
  });

  it('approves the selected reviews in bulk', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    await screen.findByTestId('review-queue');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select review rev_1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Approve selected' }));
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/bulk-moderate'))?.body).toEqual({
        ids: ['rev_1'],
        action: 'approve',
      });
    });
  });

  it('rejects the selected reviews in bulk with a note and the authors notified', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    await screen.findByTestId('review-queue');
    await userEvent.click(screen.getByRole('checkbox', { name: 'Select review rev_1' }));
    await userEvent.click(screen.getByRole('button', { name: 'Reject selected' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.type(within(dialog).getByLabelText('Note for staff (optional)'), 'Reklama');
    await userEvent.click(within(dialog).getByRole('checkbox'));
    await userEvent.click(within(dialog).getByRole('button', { name: 'Reject' }));
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/bulk-moderate'))?.body).toEqual({
        ids: ['rev_1'],
        action: 'reject',
        reason: 'spam',
        note: 'Reklama',
        notify_author: true,
      });
    });
  });

  it('hides the moderation actions without reviews:moderate', async () => {
    render('', ['reviews:read']);
    await screen.findByTestId('review-explanation');
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Reject' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save reply' })).toBeNull();
  });

  it('saves a public reply', async () => {
    const calls: Call[] = [];
    render('', ALL_PERMISSIONS, calls);
    await screen.findByTestId('review-explanation');
    await userEvent.type(screen.getByLabelText('Reply text'), 'Žao nam je, javite nam se.');
    await userEvent.click(screen.getByRole('button', { name: 'Save reply' }));
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/reply-upsert'))?.body).toEqual({
        review_id: 'rev_1',
        body: 'Žao nam je, javite nam se.',
        is_public: true,
      });
    });
  });

  it('lists all reviews and filters by status', async () => {
    const calls: Call[] = [];
    render('?tab=all&status=rejected', ALL_PERMISSIONS, calls);
    const table = await screen.findByTestId('reviews-table');
    expect(within(table).getByText('Amra K.')).toBeTruthy();
    expect(calls.find((call) => call.url.startsWith(`${API}/review?`))?.url).toContain(
      'status=rejected',
    );
  });

  it('shows the product, variant, order and author of the open review (§12.6)', async () => {
    render('?tab=all&review=rev_1');
    const product = await screen.findAllByRole('link', { name: 'Klupa Pro' });
    expect(product.at(-1)?.getAttribute('href')).toBe(`${BASE}/products/prd_1`);
    expect(screen.getAllByText('Variant: Crna').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Order 1042' }).getAttribute('href')).toBe(
      `${BASE}/orders/ord_1`,
    );
    expect(screen.getByTestId('review-author-stats').textContent).toBe('3 reviews, 1 published');
  });

  it('sorts and filters all reviews by category (§12.7)', async () => {
    const calls: Call[] = [];
    render('?tab=all&sort=rating_asc&category=cat_1', ALL_PERMISSIONS, calls);
    const table = await screen.findByTestId('reviews-table');
    expect(within(table).getByRole('link', { name: 'Klupa Pro' })).toBeTruthy();
    const list = calls.find((call) => call.url.startsWith(`${API}/review?`))?.url ?? '';
    expect(list).toContain('sort=rating_asc');
    expect(list).toContain('category_ids=cat_1');
    expect(await screen.findByRole('combobox', { name: 'Category' })).toBeTruthy();
  });

  it('shows the reported review in short and filters reports by reason (§12.8)', async () => {
    const calls: Call[] = [];
    render('?tab=reports&report_reason=fake', ALL_PERMISSIONS, calls);
    const reports = await screen.findByTestId('review-reports');
    expect(within(reports).getByText('Raspalo se nakon sedmice…')).toBeTruthy();
    expect(within(reports).getByText('Klupa Pro')).toBeTruthy();
    expect(calls.find((call) => call.url.startsWith(`${API}/review-report`))?.url).toContain(
      'reason=fake',
    );
  });

  it('dismisses the reports of a review', async () => {
    const calls: Call[] = [];
    render('?tab=reports', ALL_PERMISSIONS, calls);
    const reports = await screen.findByTestId('review-reports');
    expect(within(reports).getByText('1 report')).toBeTruthy();
    await userEvent.click(within(reports).getByRole('button', { name: 'Dismiss all' }));
    await waitFor(() => {
      expect(calls.find((entry) => entry.url.includes('/report-resolve'))?.body).toEqual({
        report_ids: ['rrp_1'],
        action: 'dismiss',
      });
    });
  });

  it('saves the changed profanity words', async () => {
    const calls: Call[] = [];
    render('?tab=settings', ALL_PERMISSIONS, calls);
    const form = await screen.findByTestId('review-settings');
    const words = within(form).getByLabelText(/Blocked words/);
    await userEvent.clear(words);
    await userEvent.type(words, 'glupo{enter}kreten{enter}glupo');
    await userEvent.click(within(form).getByRole('button', { name: 'Save settings' }));
    await waitFor(() => {
      expect(
        calls.find(
          (entry) => entry.url.startsWith(`${API}/review-settings`) && entry.method === 'PATCH',
        )?.body,
      ).toEqual({ profanity_custom_words: ['glupo', 'kreten'], expected_version: 3 });
    });
  });

  it('previews the unsaved auto-publish mode on recent reviews (§12.10)', async () => {
    const calls: Call[] = [];
    render('?tab=settings', ALL_PERMISSIONS, calls);
    const form = await screen.findByTestId('review-settings');
    await userEvent.click(
      within(form).getByRole('radio', { name: 'Publish every review that passes the filters' }),
    );
    await userEvent.click(within(form).getByRole('button', { name: 'Preview on recent reviews' }));
    const status = await within(form).findByRole('status');
    expect(status.textContent).toContain('41 of 50');
    expect(status.textContent).toContain('5 reviews would get a different decision');
    const preview = calls.find((entry) => entry.url.includes('/preview-auto-publish'));
    expect(preview?.method).toBe('POST');
    expect(preview?.body).toEqual({ auto_publish_mode: 'always' });
    // Nothing was saved.
    expect(calls.some((entry) => entry.method === 'PATCH')).toBe(false);
  });

  it('shows the settings read-only without reviews:configure', async () => {
    render('?tab=settings', ['reviews:read']);
    const form = await screen.findByTestId('review-settings');
    expect(within(form).queryByRole('button', { name: 'Save settings' })).toBeNull();
    expect(within(form).getByText(/reviews:configure/)).toBeTruthy();
  });
});
