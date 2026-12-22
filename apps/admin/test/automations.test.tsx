import {
  journeyDraftGet,
  journeyGet,
  journeyList,
  journeyValidate,
  recipeList,
  templateList,
} from '@commerce/contracts';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { insertStep, removeStep, stepNumbers } from '../src/features/automations';
import { renderDashboard } from './dashboard-fixture';

const BASE = '/demo/webshop/production/campaigns';
const STAMP = '2026-12-01T10:00:00.000Z';
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const page = {
  has_next_page: false,
  has_previous_page: false,
  start_cursor: null,
  end_cursor: null,
};

const CUSTOM = { type: 'order_aggregate', metric: 'aov', operator: 'lt', value: 3 } as const;

const GRAPH = {
  schema_version: 1 as const,
  nodes: [
    { id: 't', type: 'trigger', config: {} },
    {
      id: 'wait',
      type: 'delay',
      config: { mode: 'duration', duration: { amount: 1, unit: 'day' } },
    },
    {
      id: 'check',
      type: 'condition',
      config: { conditions: { type: 'group', op: 'and', conditions: [CUSTOM] } },
    },
  ],
  edges: [
    { from: 't', port: 'next', to: 'wait' },
    { from: 'wait', port: 'next', to: 'check' },
  ],
};

const TRIGGER = { type: 'event' as const, event: 'checkout.abandoned' };

const VERSION = {
  id: 'jrv_1',
  journey_id: 'jrn_1',
  version_number: 1,
  status: 'draft' as const,
  trigger_type: 'event' as const,
  trigger_config: TRIGGER,
  graph: GRAPH,
  entry_filter: null,
  exit_conditions: [],
  goal: null,
  re_entry_policy: 'never' as const,
  re_entry_cooldown_seconds: null,
  concurrency_key: null,
  concurrency_conflict: 'skip' as const,
  validation: { errors: [], warnings: [] },
  change_note: null,
  published_at: null,
  version: 3,
};

const JOURNEY = {
  id: 'jrn_1',
  name: 'Cart reminders',
  description: null,
  status: 'draft' as const,
  trigger_type: 'event' as const,
  message_class: 'marketing' as const,
  transactional_justification: null,
  priority: 50,
  default_topic_id: null,
  recipe_key: null,
  recipe_detached: false,
  in_progress: 4,
  starts_when: TRIGGER,
  entry_rejections: {},
  active_version_number: null,
  has_draft: true,
  activated_at: null,
  paused_at: null,
  stopped_at: null,
  archived_at: null,
  created_at: STAMP,
  updated_at: STAMP,
  version: 1,
};

const empty = { items: [], page_info: page };
const recipes = recipeList.output.parse({
  items: ['abandoned_cart', 'welcome_series', 'post_purchase_thank_you', 'win_back'].map((key) => ({
    key,
    journey: null,
    settings: null,
    templates: {},
  })),
});

function render(
  path = BASE,
  permissions = ['automations:read', 'automations:write', 'automations:publish', 'templates:write'],
  live: unknown = null,
) {
  const sent: { url: string; body: unknown }[] = [];
  renderDashboard(path, {
    permissions,
    handle: (url, init) => {
      const method = init?.method ?? 'GET';
      if (url.includes('user-preference')) {
        return json({
          values: { 'campaigns.technical_details': false },
          defaults: ['campaigns.technical_details'],
        });
      }
      if (url.includes('/recipe')) return json(recipes);
      if (url.includes('/template')) return json(templateList.output.parse(empty));
      if (url.includes('/validate')) {
        return json(
          journeyValidate.output.parse({
            errors: [{ code: 'JRN_COUPON_MISSING', node_id: 'check', severity: 'error' }],
            warnings: [],
          }),
        );
      }
      if (url.includes('draft')) {
        if (method !== 'GET') {
          sent.push({ url, body: JSON.parse((init?.body as string | undefined) ?? '{}') });
          return json(journeyDraftGet.output.parse(VERSION));
        }
        return json(journeyDraftGet.output.parse(VERSION));
      }
      if (url.includes('/journey/jrn_1')) {
        return json(journeyGet.output.parse({ ...JOURNEY, active_version: live }));
      }
      if (url.includes('/journey')) {
        return json(journeyList.output.parse({ items: [JOURNEY], page_info: page }));
      }
      return undefined;
    },
  });
  return { sent };
}

describe('the Automations tab (F19 §12.0.3, F19.18)', () => {
  it('shows the four ready-made automations and the list with who is in each', async () => {
    render();
    for (const name of [
      'Abandoned cart',
      'Welcome new subscribers',
      'After a purchase',
      'Win back customers',
    ]) {
      expect(await screen.findByRole('listitem', { name })).toHaveTextContent('Not set up');
    }
    const row = await screen.findByRole('listitem', { name: 'Cart reminders' });
    expect(row).toHaveTextContent('Not turned on');
    expect(row).toHaveTextContent('4');
    expect(document.body.textContent).not.toMatch(/journey|trigger|payload/i);
  });
});

describe('the step editor (F19 §12.0.3, F19.18)', () => {
  const EDITOR = `${BASE}/automations/jrn_1`;

  it('draws the steps, keeps a custom rule and blocks turning on with a problem', async () => {
    render(EDITOR);
    expect(await screen.findByRole('button', { name: 'Step 1: Wait' })).toHaveTextContent('1 day');
    expect(screen.getByRole('button', { name: 'Step 2: Check' })).toHaveTextContent('Custom rule');
    expect(await screen.findByRole('button', { name: '1 problem' })).toBeVisible();
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
  });

  it('adds a step on a line and saves the draft', async () => {
    const user = userEvent.setup();
    const { sent } = render(EDITOR);
    await screen.findByRole('button', { name: 'Step 1: Wait' });
    await user.click(screen.getAllByRole('button', { name: 'Add a step' })[0] as HTMLElement);
    await user.click(await screen.findByRole('menuitem', { name: 'Send an email' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({ expected_version: 3 });
  });

  it('is read only without the right to change it', async () => {
    render(EDITOR, ['automations:read'], { ...VERSION, status: 'published' as const });
    expect(await screen.findByText('You can look, but not change this.')).toBeVisible();
    expect(await screen.findByRole('button', { name: 'Step 1: Wait' })).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a step' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Turn on' })).not.toBeInTheDocument();
  });
});

describe('editing the steps', () => {
  it('puts a step on a line and takes it out again', () => {
    const added = insertStep(GRAPH, 'wait', 'next', 'send_email');
    expect([...stepNumbers(added.graph).keys()]).toEqual(['wait', added.id, 'check']);
    expect(removeStep(added.graph, added.id)).toEqual(GRAPH);
  });

  it('sends a code step with no code and a failing one the same way', () => {
    const code = insertStep(GRAPH, 'check', 'true', 'issue_coupon');
    const limited = insertStep(code.graph, code.id, 'limited', 'send_email');
    const ports = limited.graph.edges.filter((edge) => edge.to === limited.id);
    expect(ports.map((edge) => edge.port)).toEqual(['limited', 'failure']);
  });

  it('drops the steps only a removed check led to', () => {
    const branch = insertStep(GRAPH, 'check', 'false', 'delay');
    const without = removeStep(branch.graph, 'check');
    expect(without.nodes.map((node) => node.id)).toEqual(['t', 'wait']);
  });
});

describe('the automation screens in Bosnian, Croatian and Serbian (AC-F19-94)', () => {
  it('has every text translated, without a banned word', async () => {
    const { bannedWordsIn } = await import('@commerce/messages');
    const { automationsMessages, editorMessages, setupMessages, recipeNames } =
      await import('../src/features/automations');
    const keys: { key: string; source: string }[] = [];
    const walk = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ('key' in value && 'source' in value) keys.push(value as { key: string; source: string });
      else Object.values(value).forEach(walk);
    };
    walk([automationsMessages, editorMessages, setupMessages, recipeNames]);
    expect(keys.length).toBeGreaterThan(150);
    // Words that are the same in these languages.
    const same = new Set(['E-mail', 'Email']);
    for (const language of ['bs', 'hr', 'sr']) {
      const file = (await import(`../../../packages/messages/translations/${language}.json`)) as {
        default: Record<string, string>;
      };
      const problems = keys.filter(({ key, source }) => {
        const text = file.default[key];
        if (text === undefined) return true;
        if (text === source && !same.has(source)) return true;
        return bannedWordsIn(key, text).some((word) => word !== 'e-mail');
      });
      expect(problems.map((item) => `${language}: ${item.key}`)).toEqual([]);
    }
  });
});
