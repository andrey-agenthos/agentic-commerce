import {
  compileRecipe,
  defaultRecipeSettings,
  journeyCreateFromRecipe,
  journeyDraftGet,
  journeyGet,
  journeyList,
  journeyResultsList,
  journeyUpdate,
  journeyValidate,
  recipeList,
  templateList,
  type JourneyGraph,
  type JourneyLayout,
} from '@commerce/contracts';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import {
  connect,
  dropTarget,
  EMPTY_HISTORY,
  insertStep,
  record,
  redo,
  removeStep,
  resolvePositions,
  setupPreview,
  stepNumbers,
  undo,
} from '../src/features/automations';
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

const recipeStates = [
  'abandoned_cart',
  'welcome_series',
  'post_purchase_thank_you',
  'win_back',
].map((key) => ({ key, journey: null, settings: null, templates: {} }));
/** The saved emails; none are found unless a test says so. */
let emailNames: { id: string; name: string }[] = [];
const EMAIL = {
  id: 'tpl_1',
  key: 'welcome',
  name: 'Welcome',
  kind: 'message',
  channel: 'email',
  category: 'marketing',
  editor: 'code',
  layout_template_id: null,
  is_system: false,
  system_key: null,
  description: null,
  folder: null,
  tags: [],
  usage: { journeys: [], broadcasts: [], notifications: [] },
  status: 'active',
  published: null,
  draft: {
    version_number: 1,
    status: 'draft',
    locales: ['bs'],
    published_at: null,
    updated_at: STAMP,
  },
  version: 1,
  created_at: STAMP,
  updated_at: STAMP,
};
let recipes = recipeList.output.parse({ items: recipeStates });

type Fake = {
  permissions?: string[];
  live?: unknown;
  graph?: JourneyGraph;
  layout?: JourneyLayout | null;
  journey?: Partial<typeof JOURNEY> | { recipe_key: string };
};

const ALL = ['automations:read', 'automations:write', 'automations:publish', 'templates:write'];

/** A fake API that keeps what is saved, so that a reload shows it. */
function fakeApi(options: Fake = {}) {
  const sent: { operation: string; body: Record<string, unknown> }[] = [];
  const stored = {
    version: VERSION.version,
    graph: (options.graph ?? GRAPH) as JourneyGraph,
    layout: options.layout ?? null,
  };
  const draft = () =>
    journeyDraftGet.output.parse({ ...VERSION, graph: stored.graph, version: stored.version });
  const handle = (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const body = JSON.parse((init?.body as string | undefined) ?? '{}') as Record<string, unknown>;
    if (url.includes('user-preference')) {
      return json({
        values: { 'campaigns.technical_details': false },
        defaults: ['campaigns.technical_details'],
      });
    }
    if (url.includes('/journey/results-list')) {
      const { journey_ids } = body as { journey_ids: string[] };
      return json(
        journeyResultsList.output.parse({
          attribution: { click_window_hours: 120, open_window_hours: 0 },
          items: journey_ids.map((journey_id) => ({
            journey_id,
            recipients: 9,
            waiting: 0,
            sent: 9,
            delivered: 9,
            opened: 5,
            clicked: 4,
            unsubscribed: 0,
            failed: 0,
            skipped: 0,
            skipped_by_reason: [],
            orders: 2,
            revenue: [
              { currency: 'BAM', gross: '120.00', net: '98.50' },
              { currency: 'EUR', gross: '20.00', net: '20.00' },
            ],
          })),
        }),
      );
    }
    if (url.includes('create-from-recipe') || url.includes('create_from_recipe')) {
      sent.push({ operation: 'create_from_recipe', body });
      return json(journeyCreateFromRecipe.output.parse(JOURNEY));
    }
    if (url.includes('/recipe')) return json(recipes);
    if (url.includes('/template')) {
      return json(
        templateList.output.parse({
          items: emailNames.map((email) => ({ ...EMAIL, ...email })),
          page_info: page,
        }),
      );
    }
    if (url.includes('/validate')) {
      return json(
        journeyValidate.output.parse({
          errors: [{ code: 'JRN_COUPON_MISSING', node_id: 'check', severity: 'error' }],
          // The end of a path is not counted as a problem.
          warnings: [{ code: 'JRN_DANGLING_PORT', node_id: 'check', severity: 'warning' }],
        }),
      );
    }
    if (url.includes('draft')) {
      if (method !== 'GET') {
        sent.push({ operation: 'draft_save', body });
        stored.graph = body['graph'] as JourneyGraph;
        stored.version += 1;
      }
      return json(draft());
    }
    if (url.includes('/journey/jrn_1')) {
      if (method === 'PATCH') {
        sent.push({ operation: 'update', body });
        stored.layout = body['layout'] as JourneyLayout;
        return json(journeyUpdate.output.parse(JOURNEY));
      }
      return json(
        journeyGet.output.parse({
          ...JOURNEY,
          ...options.journey,
          active_version: options.live ?? null,
          layout: stored.layout,
        }),
      );
    }
    if (url.includes('/journey')) {
      return json(journeyList.output.parse({ items: [JOURNEY], page_info: page, total_count: 1 }));
    }
    return undefined;
  };
  return { sent, stored, handle };
}

function render(path = BASE, permissions = ALL, live: unknown = null, api = fakeApi({ live })) {
  const view = renderDashboard(path, { permissions, handle: api.handle });
  return { ...view, sent: api.sent, stored: api.stored };
}

const editor = (options: Fake = {}) => {
  const api = fakeApi(options);
  return { api, ...render(EDITOR, options.permissions ?? ALL, null, api) };
};
const EDITOR = `${BASE}/automations/jrn_1`;

const card = (name: string) => screen.findByRole('button', { name });
/**
 * Selects a card. A plain click: jsdom gives a pointer press no `view`, which the library that
 * moves the canvas reads.
 */
const select = async (name: string) => {
  const found = await card(name);
  found.focus();
  fireEvent.click(found);
  return found;
};
const graphOf = (body: Record<string, unknown> | undefined) => body?.['graph'] as JourneyGraph;
const typesOf = (graph: JourneyGraph) => graph.nodes.map((node) => node.type);
const steps = () => screen.getByRole('complementary', { name: 'Details' });

describe('the Automations tab (F19 §12.0.3, F19.18)', () => {
  const row = () => screen.findByRole('row', { name: /Cart reminders/ });

  it('is the standard list: state, what starts it and who is in it, with search', async () => {
    render();
    const found = await row();
    expect(found).toHaveTextContent('Not turned on');
    expect(found).toHaveTextContent('4');
    expect(screen.getByRole('searchbox')).toBeVisible();
    expect(screen.queryByRole('listitem', { name: 'Win back customers' })).not.toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/journey|trigger|payload/i);
    expect(screen.getByText('1 automation')).toBeVisible();
    // What the emails brought in needs the right to see them.
    expect(screen.queryByText('Revenue')).not.toBeInTheDocument();
  });

  it('shows orders and revenue per automation, after refunds and per currency (F19.20)', async () => {
    render(BASE, ['automations:read', 'messages:read']);
    const found = await row();
    await waitFor(() => {
      expect(found).toHaveTextContent(/98[.,]50.*20[.,]00/);
    });
    expect(within(found).getByRole('button', { name: 'Results: 2' })).toBeVisible();
    expect(
      screen.getByText('An order counts when the customer clicked an email up to 5 days earlier.'),
    ).toBeInTheDocument();
  });

  it('starts a ready-made automation from New automation', async () => {
    const user = userEvent.setup();
    const { sent } = render(BASE, [...ALL, 'discounts:read']);
    await row();
    await user.click(screen.getByRole('button', { name: 'New automation' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(await within(dialog).findByRole('combobox', { name: 'Start from' }));
    await user.click(await screen.findByRole('option', { name: 'Abandoned cart' }));
    await user.click(within(dialog).getByRole('button', { name: 'Continue' }));
    expect(await screen.findByRole('form', { name: 'Abandoned cart' })).toBeVisible();
    expect(sent).toEqual([]);
  });
});

const recipeJourney = () =>
  recipeList.output.parse({
    items: recipeStates.map((state) =>
      state.key === 'abandoned_cart'
        ? {
            ...state,
            journey: { ...JOURNEY, recipe_key: 'abandoned_cart' },
            settings: defaultRecipeSettings('abandoned_cart'),
            templates: { offer: 'tpl_2', reminder: 'tpl_1', last_call: 'tpl_5' },
          }
        : state,
    ),
  });

async function withRecipe(run: () => Promise<void>) {
  const untouched = recipes;
  recipes = recipeJourney();
  try {
    await run();
  } finally {
    recipes = untouched;
  }
}

describe('the setup of a ready-made automation (F19 §8.15.0)', () => {
  const SETUP = `${BASE}/automations/setup/abandoned_cart`;
  const PERMISSIONS = [...ALL, 'discounts:read'];

  it('shows the steps on the canvas and creates nothing for someone who only looks', async () => {
    const user = userEvent.setup();
    const { sent } = render(SETUP, PERMISSIONS);
    expect(await screen.findByRole('button', { name: /Step 1: Send an email/ })).toHaveTextContent(
      'Cart reminder',
    );
    expect(screen.getByRole('button', { name: /: Give a discount code/ })).toHaveTextContent(
      'New discount of 10 %',
    );
    expect(screen.getByRole('form', { name: 'Abandoned cart' })).toBeVisible();
    // The steps follow the answers, and nothing is saved by trying them.
    await user.click(screen.getByRole('switch', { name: /discount/i }));
    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: /: Give a discount code/ }),
      ).not.toBeInTheDocument();
    });
    expect(screen.queryByRole('button', { name: 'Add a step' })).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('creates the draft when saved', async () => {
    const user = userEvent.setup();
    const { sent } = render(SETUP, PERMISSIONS);
    await screen.findByRole('button', { name: /Step 1: Send an email/ });
    await user.click(screen.getByRole('button', { name: 'Save without turning on' }));
    await waitFor(() => {
      expect(sent.map((item) => item.operation)).toEqual(['create_from_recipe']);
    });
    expect(sent[0]?.body).toMatchObject({ recipe_key: 'abandoned_cart' });
    // Its own page is next.
    expect(await card('Step 1: Wait')).toBeVisible();
  });

  it('is in the panel of the draft, with the emails in the order customers get them', async () => {
    await withRecipe(async () => {
      editor({ journey: { recipe_key: 'abandoned_cart' } });
      const emails = await screen.findByRole('region', { name: 'Your emails' });
      expect(
        within(emails)
          .getAllByRole('listitem')
          .map((item) => item.textContent),
      ).toEqual([
        'Cart reminderEdit email',
        'Cart with a discountEdit email',
        'Last reminderEdit email',
      ]);
    });
  });

  it('calls a saved email by its own name, on the card and in the panel', async () => {
    await withRecipe(async () => {
      emailNames = [{ id: 'tpl_1', name: 'Come and get it' }];
      try {
        editor({ journey: { recipe_key: 'abandoned_cart' } });
        const emails = await screen.findByRole('region', { name: 'Your emails' });
        expect(await within(emails).findByText('Come and get it')).toBeVisible();
      } finally {
        emailNames = [];
      }
    });
  });

  it('says that changing a step ends the short setup, before it does (BR-F19-67)', async () => {
    await withRecipe(async () => {
      const user = userEvent.setup();
      const { sent } = editor({ journey: { recipe_key: 'abandoned_cart' } });
      await screen.findByRole('region', { name: 'Your emails' });
      await select('Step 1: Wait');
      await user.keyboard('{Delete}');
      const dialog = await screen.findByRole('dialog', {
        name: 'Change the steps yourself?',
      });
      expect(sent).toEqual([]);
      await user.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      expect(sent).toEqual([]);
      await user.keyboard('{Delete}');
      await user.click(
        within(await screen.findByRole('dialog')).getByRole('button', {
          name: 'Change the steps',
        }),
      );
      await waitFor(() => {
        expect(sent.map((item) => item.operation)).toEqual(['draft_save']);
      });
    });
  });

  it('keeps the short setup when cards are only moved', async () => {
    await withRecipe(async () => {
      const user = userEvent.setup();
      const { sent } = editor({ journey: { recipe_key: 'abandoned_cart' } });
      await screen.findByRole('region', { name: 'Your emails' });
      (await card('Step 1: Wait')).focus();
      await user.keyboard('{Enter}{ArrowRight}');
      await waitFor(() => {
        expect(sent.map((item) => item.operation)).toContain('update');
      });
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(sent.map((item) => item.operation)).not.toContain('draft_save');
    });
  });
});

describe('the step editor (F19 §12.0.3, F19.18)', () => {
  it('draws the steps, keeps a custom rule and blocks turning on with a problem', async () => {
    editor();
    expect(await card('Step 1: Wait')).toHaveTextContent('1 day');
    expect(await card('Step 2: Check')).toHaveTextContent('Custom rule');
    expect(await screen.findAllByRole('button', { name: '1 problem' })).not.toHaveLength(0);
    expect(screen.getByRole('button', { name: 'Turn on' })).toBeDisabled();
    expect(steps()).toHaveTextContent('This automation');
    // The library's own words are not the merchant's (F19 §8.20).
    expect(screen.queryByText('React Flow')).toBeNull();
    expect(document.body.innerHTML.match(/aria-roledescription="(node|edge)"|Edge from/)?.[0]).toBe(
      undefined,
    );
  });

  it('has the secondary buttons in one menu for a phone', async () => {
    const user = userEvent.setup();
    editor();
    await card('Step 1: Wait');
    await user.click(screen.getByRole('button', { name: 'More actions' }));
    expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
      'Tidy up',
      '1 problem',
      'Settings',
      'Customers',
    ]);
    await user.click(screen.getByRole('menuitem', { name: 'Settings' }));
    expect(await screen.findByRole('dialog', { name: 'Settings' })).toBeVisible();
  });

  it('keeps the sidebar as icons while the editor is open', async () => {
    editor();
    await card('Step 1: Wait');
    expect(screen.getByRole('button', { name: 'Toggle sidebar' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  });

  it('adds a step on a line and saves the draft', async () => {
    const user = userEvent.setup();
    const { sent } = editor();
    await card('Step 1: Wait');
    (screen.getAllByRole('button', { name: 'Add a step' })[0] as HTMLElement).focus();
    await user.keyboard('{Enter}');
    await user.click(await screen.findByRole('menuitem', { name: 'Send an email' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(sent[0]?.body).toMatchObject({ expected_version: 3 });
    expect(await card('Step 1: Send an email')).toHaveAttribute('aria-pressed', 'true');
  });

  it('adds a step from the list after the selected one, and finds one by search', async () => {
    const user = userEvent.setup();
    const { sent } = editor();
    await select('Step 1: Wait');
    await user.keyboard('/');
    await user.keyboard('email');
    expect(screen.queryByRole('button', { name: /^Wait/ })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /^Send an email/ }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    const graph = graphOf(sent[0]?.body);
    const added = graph.nodes.find((node) => node.type === 'send_email')?.id;
    expect(graph.edges).toContainEqual(expect.objectContaining({ from: 'wait', to: added }));
    expect(graph.edges).toContainEqual(expect.objectContaining({ from: added, to: 'check' }));
  });

  it('takes a step dragged from the list to where it is let go', async () => {
    const { sent } = editor();
    await card('Step 1: Wait');
    const canvas = screen.getByRole('group', { name: 'Steps' });
    canvas.getBoundingClientRect = () => new DOMRect(0, 0, 2000, 2000);
    const source = screen.getByRole('button', { name: /^Send an email/ });
    fireEvent.pointerDown(source, { button: 0, buttons: 1, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(source, { buttons: 1, clientX: 1500, clientY: 1500 });
    fireEvent.pointerUp(source, { clientX: 1500, clientY: 1500 });
    await waitFor(() => {
      expect(sent.map((item) => item.operation).sort()).toEqual(['draft_save', 'update']);
    });
    const added = graphOf(sent.find((item) => item.operation === 'draft_save')?.body).nodes.find(
      (node) => node.type === 'send_email',
    )?.id as string;
    const layout = sent.find((item) => item.operation === 'update')?.body['layout'];
    expect((layout as JourneyLayout)[added]).toBeDefined();
  });

  it('connects two steps by dragging from a dot onto a card', async () => {
    const { sent } = editor({ graph: { ...GRAPH, edges: GRAPH.edges.slice(0, 1) } });
    await card('Step 1: Wait');
    const target = screen.getByRole('button', { name: /: Check/ });
    const dot = document.querySelector('.react-flow__handle.source[data-nodeid="wait"]');
    expect(dot).not.toBeNull();
    // jsdom lays nothing out: say what is under the pointer when the line is let go.
    // jsdom has no `elementFromPoint` of its own.
    const under = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
    document.elementFromPoint = () => target;
    fireEvent.mouseDown(dot as Element, { button: 0, clientX: 10, clientY: 10 });
    fireEvent.mouseMove(document, { clientX: 400, clientY: 400 });
    fireEvent.mouseUp(document, { clientX: 400, clientY: 400 });
    if (under) Object.defineProperty(document, 'elementFromPoint', under);
    else Reflect.deleteProperty(document, 'elementFromPoint');
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(graphOf(sent[0]?.body).edges).toContainEqual(
      expect.objectContaining({ from: 'wait', port: 'next', to: 'check' }),
    );
  });

  it('connects from the panel, without dragging', async () => {
    const user = userEvent.setup();
    const { sent } = editor();
    await select('Step 1: Wait');
    await user.click(within(steps()).getByRole('combobox', { name: 'Then' }));
    await user.click(await screen.findByRole('option', { name: 'Ends here' }));
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(graphOf(sent[0]?.body).edges.filter((edge) => edge.from === 'wait')).toEqual([]);
  });

  it('removes a step with Delete, joins the path again, and takes it back', async () => {
    const user = userEvent.setup();
    const { sent } = editor();
    await select('Step 1: Wait');
    await user.keyboard('{Delete}');
    await waitFor(() => {
      expect(sent).toHaveLength(1);
    });
    expect(typesOf(graphOf(sent[0]?.body))).toEqual(['trigger', 'condition']);
    expect(graphOf(sent[0]?.body).edges).toContainEqual(
      expect.objectContaining({ from: 't', to: 'check' }),
    );
    expect(await screen.findByRole('status')).toHaveTextContent('Step removed');

    await user.keyboard('{Control>}z{/Control}');
    await waitFor(() => {
      expect(sent).toHaveLength(2);
    });
    expect(typesOf(graphOf(sent[1]?.body))).toEqual(['trigger', 'delay', 'condition']);
    expect(sent[1]?.body).toMatchObject({ expected_version: 4 });

    await user.keyboard('{Control>}{Shift>}z{/Shift}{/Control}');
    await waitFor(() => {
      expect(sent).toHaveLength(3);
    });
    expect(typesOf(graphOf(sent[2]?.body))).toEqual(['trigger', 'condition']);
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(sent).toHaveLength(4);
    });
    expect(screen.getByRole('button', { name: 'Redo' })).toBeEnabled();
  });

  it('moves a card with the arrow keys and finds it there after a reload', async () => {
    const user = userEvent.setup();
    const first = editor();
    (await card('Step 1: Wait')).focus();
    await user.keyboard('{Enter}{ArrowRight}');
    await waitFor(() => {
      expect(first.sent.map((item) => item.operation)).toEqual(['update']);
    });
    const saved = first.stored.layout as JourneyLayout;
    expect(saved['wait']).toBeDefined();
    first.unmount();

    editor({ layout: saved });
    const again = await card('Step 1: Wait');
    expect(again.style.transform).toBe(
      `translate(${String(saved['wait']?.x)}px, ${String(saved['wait']?.y)}px)`,
    );
  });

  it('forgets where the cards were on Tidy up', async () => {
    const user = userEvent.setup();
    const { sent } = editor({ layout: { wait: { x: 500, y: 500 } } });
    await card('Step 1: Wait');
    await user.click(screen.getByRole('button', { name: 'Tidy up' }));
    await waitFor(() => {
      expect(sent).toEqual([{ operation: 'update', body: { layout: {} } }]);
    });
  });

  it('is read only without the right to change it', async () => {
    render(EDITOR, ['automations:read'], { ...VERSION, status: 'published' as const });
    expect(await screen.findByText('You can look, but not change this.')).toBeVisible();
    expect(await card('Step 1: Wait')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Add a step' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Send an email/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Undo' })).not.toBeInTheDocument();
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

  it('joins the path again when only one way went on, and drops the rest when both did', () => {
    const one = insertStep(GRAPH, 'check', 'false', 'delay');
    expect(removeStep(one.graph, 'check').nodes.map((node) => node.id)).toEqual([
      't',
      'wait',
      one.id,
    ]);
    const both = insertStep(one.graph, 'check', 'true', 'send_email');
    expect(removeStep(both.graph, 'check').nodes.map((node) => node.id)).toEqual(['t', 'wait']);
  });

  it('refuses a connection that would go round in a circle', () => {
    expect(connect(GRAPH, 'check', 'true', 'wait')).toBe(GRAPH);
    expect(connect(GRAPH, 'check', 'true', 't')).toBe(GRAPH);
  });

  it('undoes and redoes', () => {
    const first = { graph: GRAPH, layout: null };
    const second = { graph: insertStep(GRAPH, 't', 'next', 'delay').graph, layout: null };
    const history = record(EMPTY_HISTORY, first);
    const back = undo(history, second);
    expect(back?.document).toBe(first);
    expect(redo(back?.history ?? EMPTY_HISTORY, first)?.document).toBe(second);
    expect(undo(EMPTY_HISTORY, first)).toBeNull();
  });

  it('keeps saved positions and lays out the rest', () => {
    const automatic = new Map([
      ['t', { x: 0, y: 0 }],
      ['wait', { x: 0, y: 130 }],
      ['check', { x: 0, y: 260 }],
    ]);
    const positions = resolvePositions(GRAPH, { wait: { x: 300, y: 90 } }, automatic);
    expect(positions.get('wait')).toEqual({ x: 300, y: 90 });
    // The rest keep their place next to the step above them.
    expect(positions.get('check')).toEqual({ x: 300, y: 220 });
    // A step let go on a line goes into that line.
    expect(dropTarget(GRAPH, automatic, { x: 120, y: 93 })).toMatchObject({ from: 't' });
    expect(dropTarget(GRAPH, automatic, { x: 900, y: 900 })).toBeNull();
  });

  it('draws the setup by the rule that builds it', () => {
    const state = recipeList.output.parse({ items: recipeStates }).items[0];
    const settings = defaultRecipeSettings('abandoned_cart');
    const drawn = setupPreview(
      'abandoned_cart',
      settings,
      state as NonNullable<typeof state>,
      null,
    );
    const built = compileRecipe('abandoned_cart', settings, {
      templates: {
        reminder: 'new:reminder',
        offer: 'new:offer',
        expiring: 'new:expiring',
        still_there: 'new:still_there',
        last_call: 'new:last_call',
      },
      voucherId: 'new',
      topicId: 'preview',
      segmentId: 'preview',
    });
    expect(drawn).toEqual(built);
  });
});

describe('the automation screens in Bosnian, Croatian and Serbian (AC-F19-94)', () => {
  it('has every text translated, without a banned word', async () => {
    const { bannedWordsIn } = await import('@commerce/messages');
    const { automationsMessages, canvasMessages, editorMessages, setupMessages, recipeNames } =
      await import('../src/features/automations');
    const keys: { key: string; source: string }[] = [];
    const walk = (value: unknown) => {
      if (!value || typeof value !== 'object') return;
      if ('key' in value && 'source' in value) keys.push(value as { key: string; source: string });
      else Object.values(value).forEach(walk);
    };
    walk([automationsMessages, canvasMessages, editorMessages, setupMessages, recipeNames]);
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
