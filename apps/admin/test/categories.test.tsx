import type { Category, CategoryNode } from '@commerce/contracts';
import { createEvent, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { allRows, keyboardPlace, planMoves, refusalOf, withMove } from '../src/features/categories';
import { renderDashboard } from './dashboard-fixture';
import { json, page } from './products-fixture';

const node = (
  id: string,
  name: string,
  depth = 0,
  children: CategoryNode[] = [],
): CategoryNode => ({
  id,
  name,
  slug: name.toLowerCase(),
  slug_path: name.toLowerCase(),
  depth,
  is_visible: true,
  children_count: children.length,
  product_count_total: 4,
  children,
});
const TREE = [
  node('cat_shoes', 'Shoes', 0, [
    node('cat_run', 'Running', 1),
    node('cat_hike', 'Hiking', 1),
    node('cat_kids', 'Kids', 1),
  ]),
  node('cat_bags', 'Bags'),
  node('cat_sale', 'Sale'),
];

/** The tree as text: names, each level in brackets. */
const shape = (nodes: readonly CategoryNode[]): string =>
  nodes
    .map(({ name, children }) => (children.length > 0 ? `${name}(${shape(children)})` : name))
    .join(' ');

const category = (id: string, extra: Partial<Category> = {}): Category => {
  const row = allRows(TREE).find((each) => each.node.id === id);
  const parent = TREE.find((each) => each.id === row?.parentId);
  return {
    id,
    name: row?.node.name ?? id,
    slug: row?.node.slug ?? id,
    slug_path: row?.node.slug_path ?? id,
    depth: row?.node.depth ?? 0,
    sort_order: 0,
    parent: parent ? { id: parent.id, name: parent.name } : null,
    ancestors: parent ? [{ id: parent.id, name: parent.name, slug: parent.slug }] : [],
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
    version: 2,
    updated_at: '2026-01-01T00:00:00.000Z',
    ...extra,
  };
};

const product = (id: string, name: string, extra: object = {}) => ({
  id,
  name,
  slug: id,
  status: 'active',
  primary_category: 'cat_shoes',
  membership: { primary: true, additional: false, via_category_id: 'cat_shoes' },
  pinned_position: null,
  visible_in_channel: null,
  ...extra,
});

type Call = { method: string; route: string; body: Record<string, unknown> };

const ALL = [
  'categories:read',
  'categories:write',
  'categories:delete',
  'products:read',
  'products:write',
];

function render(
  search = '',
  answers: Record<string, (body: Record<string, unknown>) => Response> = {},
  permissions = ALL,
) {
  const calls: Call[] = [];
  let tree: readonly CategoryNode[] = TREE;
  renderDashboard(`/demo/webshop/production/categories${search}`, {
    permissions,
    handle: (url, init) => {
      if (!url.startsWith('/env/api/')) return undefined;
      const route = new URL(url, 'http://x.test').pathname.replace('/env/api', '');
      const method = init?.method ?? 'GET';
      const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Call['body']) : {};
      // The dashboard sends requests of its own; the tests look at those of the categories.
      if (method !== 'GET' && /^\/category(\/(?!tree)|$)/.test(route))
        calls.push({ method, route, body });
      const answer = answers[`${method} ${route}`];
      if (answer) return answer(body);
      if (route.endsWith('/tree')) return json(200, { items: tree, total: 6 });
      const move = /^\/category\/(\w+)\/move$/.exec(route)?.[1];
      if (move) {
        tree = withMove(tree, {
          id: move,
          parentId: body['parent_id'] as string | null,
          index: body['position'] as number,
        });
        return json(200, { category: category(move), subtree_size: 1 });
      }
      const id = /^\/category\/(cat_\w+)$/.exec(route)?.[1];
      if (id) return json(200, category(id));
      return undefined;
    },
  });
  return calls;
}

const row = (name: string) => screen.findByRole('treeitem', { name });
const names = () => screen.getAllByRole('treeitem').map((item) => item.getAttribute('aria-label'));

/** Drags one row over a part of another: 0 is its upper edge, 1 the lower one. */
async function drag(from: string, to: string, at: number) {
  const source = await row(from);
  const target = await row(to);
  target.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);
  const dataTransfer = { setData: () => undefined, effectAllowed: '' };
  const send = (type: 'dragOver' | 'drop') => {
    const event = createEvent[type](target, { dataTransfer });
    Object.defineProperty(event, 'clientY', { value: at * 40 });
    fireEvent(target, event);
  };
  fireEvent.dragStart(source, { dataTransfer });
  send('dragOver');
  return () => {
    send('drop');
  };
}

describe('moves in the category tree (F08 §12.1.1)', () => {
  const after = (ids: string[], place: { parentId: string | null; index: number }) =>
    shape(planMoves(TREE, ids, place).moves.reduce<CategoryNode[]>(withMove, TREE));

  it('puts one or several categories in one place, in tree order', () => {
    expect(after(['cat_sale'], { parentId: null, index: 0 })).toBe(
      'Sale Shoes(Running Hiking Kids) Bags',
    );
    expect(after(['cat_run'], { parentId: 'cat_shoes', index: 2 })).toBe(
      'Shoes(Hiking Running Kids) Bags Sale',
    );
    expect(after(['cat_run', 'cat_kids', 'cat_sale'], { parentId: null, index: 2 })).toBe(
      'Shoes(Hiking) Bags Running Kids Sale',
    );
    expect(planMoves(TREE, ['cat_bags'], { parentId: null, index: 2 }).moves).toEqual([]);
  });

  it('takes the moves back in reverse', () => {
    const { moves, undo } = planMoves(TREE, ['cat_run', 'cat_bags'], {
      parentId: 'cat_shoes',
      index: 3,
    });
    const moved = moves.reduce<CategoryNode[]>(withMove, TREE);
    expect(shape(moved)).toBe('Shoes(Hiking Kids Running Bags) Sale');
    expect(shape(undo.reduce<CategoryNode[]>(withMove, moved))).toBe(shape(TREE));
  });

  it('refuses a cycle and a tree that is too deep (AC-F08-04, AC-F08-05)', () => {
    const rows = allRows(TREE);
    expect(refusalOf(rows, ['cat_shoes'], 'cat_run')).toBe('cycle');
    expect(refusalOf(rows, ['cat_shoes'], 'cat_shoes')).toBe('cycle');
    expect(refusalOf(rows, ['cat_shoes'], 'cat_bags')).toBeNull();
    const chain = Array.from({ length: 9 }, (_, depth) => depth).reduceRight<CategoryNode[]>(
      (children, depth) => [node(`d${String(depth)}`, `D${String(depth)}`, depth, children)],
      [],
    );
    const deep = allRows([...TREE, ...chain]);
    expect(refusalOf(deep, ['cat_bags'], 'd8')).toBeNull();
    expect(refusalOf(deep, ['cat_shoes'], 'd8')).toBe('depth');
  });

  it('knows where the keyboard can take a category', () => {
    const rows = allRows(TREE);
    expect(keyboardPlace(rows, 'cat_shoes', 'up')).toBeNull();
    expect(keyboardPlace(rows, 'cat_sale', 'down')).toBeNull();
    expect(keyboardPlace(rows, 'cat_bags', 'in')).toEqual({ parentId: 'cat_shoes', index: 3 });
    expect(keyboardPlace(rows, 'cat_run', 'out')).toEqual({ parentId: null, index: 1 });
  });
});

describe('categories page (F08 §12.1)', () => {
  it('moves a category by drag, between two and into one, with undo', async () => {
    const calls = render();
    (await drag('Sale', 'Bags', 0.1))();
    await waitFor(() => {
      expect(names()).toEqual(['Shoes', 'Running', 'Hiking', 'Kids', 'Sale', 'Bags']);
    });
    expect(calls[0]).toMatchObject({
      route: '/category/cat_sale/move',
      body: { parent_id: null, position: 1, create_redirects: true },
    });
    await userEvent.click(await screen.findByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(names()).toEqual(['Shoes', 'Running', 'Hiking', 'Kids', 'Bags', 'Sale']);
    });
    (await drag('Bags', 'Hiking', 0.5))();
    await waitFor(() => {
      expect(calls.at(-1)).toMatchObject({ body: { parent_id: 'cat_hike', position: 0 } });
    });
    expect((await row('Bags')).getAttribute('aria-level')).toBe('3');
  });

  it('says why a category cannot go into its own subcategory', async () => {
    const calls = render();
    const drop = await drag('Shoes', 'Running', 0.5);
    expect(screen.getByText('A category cannot be moved into itself.')).toBeTruthy();
    drop();
    expect(calls).toEqual([]);
  });

  it('puts the category back when the API refuses the move', async () => {
    render('', {
      'POST /category/cat_sale/move': () =>
        json(409, {
          errors: [{ code: 'CONFLICT', field: null, message: 'Changed by someone else.' }],
          request_id: 'req_1',
        }),
    });
    (await drag('Sale', 'Shoes', 0.1))();
    expect(await screen.findByText('Changed by someone else.')).toBeTruthy();
    await waitFor(() => {
      expect(names().at(-1)).toBe('Sale');
    });
  });

  it('walks and moves with the keyboard', async () => {
    const calls = render();
    const user = userEvent.setup();
    (await row('Shoes')).focus();
    await user.keyboard('{ArrowLeft}');
    expect(names()).toEqual(['Shoes', 'Bags', 'Sale']);
    await user.keyboard('{ArrowDown}{Control>}{ArrowDown}{/Control}');
    await waitFor(() => {
      expect(names()).toEqual(['Shoes', 'Sale', 'Bags']);
    });
    expect(calls[0]).toMatchObject({ route: '/category/cat_bags/move', body: { position: 2 } });
  });

  it('finds a category under a closed one', async () => {
    render();
    const user = userEvent.setup();
    await row('Shoes');
    await user.type(screen.getByRole('searchbox', { name: 'Search categories' }), 'hik');
    await waitFor(() => {
      expect(names()).toEqual(['Shoes', 'Hiking']);
    });
    await user.keyboard('zz');
    expect(await screen.findByText('No categories match “hikzz”.')).toBeTruthy();
    await user.keyboard('{Escape}');
    expect(await row('Bags')).toBeTruthy();
  });

  it('creates a subcategory from the menu of its parent', async () => {
    const calls = render('', {
      'POST /category': () => json(201, category('cat_run')),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Actions for Bags' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add subcategory' }));
    const dialog = await screen.findByRole('dialog', { name: 'New category' });
    expect(
      within(dialog).getByRole<HTMLInputElement>('combobox', { name: 'Parent category' }).value,
    ).toBe('Bags');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    expect(within(dialog).getByText('Enter a name.')).toBeTruthy();
    await user.type(within(dialog).getByLabelText('Name'), 'Backpacks');
    await user.click(within(dialog).getByRole('button', { name: 'Create' }));
    await waitFor(() => {
      expect(calls[0]).toMatchObject({ body: { name: 'Backpacks', parent_id: 'cat_bags' } });
    });
  });

  it('edits a category in a dialog', async () => {
    const calls = render('?item=cat_run', {
      'PATCH /category/cat_run': () => json(200, category('cat_run')),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const dialog = await screen.findByRole('dialog', { name: 'Running' });
    await user.type(within(dialog).getByLabelText('Name'), ' shoes');
    await user.click(within(dialog).getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls[0]?.body).toMatchObject({ name: 'Running shoes', expected_version: 2 });
    });
    // Untouched, so it is not sent.
    expect(calls[0]?.body).not.toHaveProperty('description');
  });

  it('moves the selected categories to a parent of choice', async () => {
    const calls = render();
    const user = userEvent.setup();
    await user.click(await screen.findByRole('checkbox', { name: 'Select Bags' }));
    await user.click(screen.getByRole('checkbox', { name: 'Select Sale' }));
    const bar = screen.getByRole('toolbar', { name: 'Actions for the selected categories' });
    await user.click(within(bar).getByRole('button', { name: 'Move to…' }));
    const dialog = await screen.findByRole('dialog', { name: 'Move 2 categories' });
    const submit = within(dialog).getByRole('button', { name: 'Move' });
    await user.click(submit);
    expect(within(dialog).getByText('Choose the parent category.')).toBeTruthy();
    await user.type(within(dialog).getByRole('combobox', { name: 'Parent category' }), 'sho');
    await user.click(await within(dialog).findByRole('option', { name: /Shoes/ }));
    await user.click(within(dialog).getByRole('radio', { name: 'First among the subcategories' }));
    await user.click(submit);
    await waitFor(() => {
      expect(names()).toEqual(['Shoes', 'Bags', 'Sale', 'Running', 'Hiking', 'Kids']);
    });
    expect(calls).toHaveLength(2);
  });

  it('shows what a delete changes and blocks it while the category is in use', async () => {
    const impact = {
      categories_deleted: 1,
      children_moved: 3,
      products_primary_reassigned: 12,
      additional_memberships_removed: 2,
      pins_removed: 1,
      references: [
        {
          module: 'F13',
          entity_type: 'promotion',
          id: 'pro_1',
          name: 'Black Friday shoes',
          status: 'active',
          blocking: true,
        },
      ],
      dry_run: true,
      deleted_ids: ['cat_shoes'],
    };
    const calls = render('?item=cat_shoes', {
      'DELETE /category/cat_shoes': () => json(200, impact),
    });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Delete' }));
    const dialog = await screen.findByRole('dialog', { name: 'Delete ‘Shoes’?' });
    expect(await within(dialog).findByText('Black Friday shoes')).toBeTruthy();
    expect(within(dialog).getByText(/Products that change their main category: 12/)).toBeTruthy();
    expect(within(dialog).getByText(/needs access to discounts/)).toBeTruthy();
    expect(within(dialog).getByRole<HTMLButtonElement>('button', { name: 'Delete' }).disabled).toBe(
      true,
    );
    expect(calls.length).toBeGreaterThan(0);
  });

  it('pins, orders and removes products', async () => {
    const calls = render('?item=cat_shoes&tab=products', {
      'GET /category/cat_shoes/products': () =>
        json(
          200,
          page([
            product('prd_1', 'Air', { pinned_position: 1 }),
            product('prd_2', 'Boost', { pinned_position: 2 }),
            product('prd_3', 'Clog', {
              membership: { primary: true, additional: false, via_category_id: 'cat_run' },
            }),
          ]),
        ),
      'POST /category/cat_shoes/pin-products': () => json(200, { pins: [] }),
      'POST /category/cat_shoes/unassign-products': () =>
        json(200, { updated: ['prd_1'], skipped: [] }),
    });
    const user = userEvent.setup();
    const pinned = await screen.findByRole('list', { name: 'Pinned first' });
    const [first, second] = within(pinned).getAllByRole('listitem');
    if (!first || !second) throw new Error('two pins expected');
    const dataTransfer = { setData: () => undefined };
    fireEvent.dragStart(second, { dataTransfer });
    fireEvent.dragOver(first, { dataTransfer });
    fireEvent.drop(first, { dataTransfer });
    await waitFor(() => {
      expect(calls[0]?.body).toEqual({ items: [{ product_id: 'prd_2', position: 1 }] });
    });
    expect(screen.getByText('Via ‘Running’')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'Actions for Air' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Remove from this category' }));
    const dialog = await screen.findByRole('dialog', { name: 'Remove ‘Air’ from this category' });
    await user.click(within(dialog).getByRole('button', { name: 'Remove' }));
    await waitFor(() => {
      expect(calls.at(-1)?.body).toEqual({ product_ids: ['prd_1'], mode: 'primary_clear' });
    });
  });

  it('saves the SEO texts and checks the structured data', async () => {
    const calls = render('?item=cat_run&tab=seo', {
      'PATCH /category/cat_run': () => json(200, category('cat_run')),
    });
    const user = userEvent.setup();
    await user.type(await screen.findByLabelText('SEO title'), 'Running shoes');
    await user.type(screen.getByLabelText('Keywords'), 'run, trail');
    const structured = screen.getByLabelText('Structured data overrides');
    await user.click(structured);
    await user.paste('[1]');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Enter a JSON object.')).toBeTruthy();
    await user.clear(structured);
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(calls[0]?.body).toMatchObject({
        seo_title: 'Running shoes',
        seo_keywords: ['run', 'trail'],
        structured_data_overrides: null,
      });
    });
  });

  it('gives a reader the tree without the tools', async () => {
    render('?item=cat_run', {}, ['categories:read']);
    expect((await row('Running')).getAttribute('draggable')).toBe('false');
    expect(await screen.findByRole('heading', { name: 'Running' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Actions for/ })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Create category' })).toBeNull();
  });

  it('refuses a user without categories:read', () => {
    render('', {}, ['products:read']);
    expect(screen.queryByRole('tree')).toBeNull();
  });
});
