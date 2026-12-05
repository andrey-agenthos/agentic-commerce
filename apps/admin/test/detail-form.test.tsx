import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useController, useFormContext } from 'react-hook-form';
import { describe, expect, it } from 'vitest';
import { defineMessage } from '../src/shared/i18n';
import {
  Card,
  DetailForm,
  MetadataEditor,
  checkEntries,
  entriesFromObject,
  entriesToObject,
  mapApiErrors,
  threeWayMerge,
  useDetailForm,
} from '../src/shared/form';
import { violations } from './lib/axe';
import {
  FakeProductServer,
  ProductUpdate,
  apiError,
  renderRoutes,
  type Product,
} from './form-fixture';

const LABELS: Record<string, ReturnType<typeof defineMessage>> = {
  name: defineMessage({ key: 't.name', source: 'Name' }),
  description: defineMessage({ key: 't.description', source: 'Description' }),
};

type Values = { name: string; description: string; metadata: ReturnType<typeof entriesFromObject> };

function TextField({ name, label }: { name: 'name' | 'description'; label: string }) {
  // Controlled through useController (FE-62): `reset()` must reach the input.
  const { control } = useFormContext<Values>();
  const { field, fieldState } = useController({ control, name });
  return (
    <>
      <label>
        {label}
        <input
          {...field}
          aria-invalid={fieldState.error ? true : undefined}
          aria-describedby={fieldState.error ? `${name}-error` : undefined}
        />
      </label>
      {fieldState.error ? <p id={`${name}-error`}>{fieldState.error.message}</p> : null}
    </>
  );
}

function Fields() {
  return (
    <>
      <TextField name="name" label="Name" />
      <TextField name="description" label="Description" />
    </>
  );
}

function ProductForm({
  server,
  withMetadata = false,
}: {
  server: FakeProductServer;
  withMetadata?: boolean;
}) {
  const detail = useDetailForm<Values, Product>({
    resource: server.product,
    toValues: (p) => ({
      name: p.name,
      description: p.description,
      metadata: entriesFromObject(p.metadata),
    }),
    toPayload: (v) => ({ name: v.name, description: v.description }),
    schema: ProductUpdate,
    validate: (v) =>
      checkEntries(v.metadata).rows.flatMap((problem, i) =>
        problem ? [{ name: `metadata.${String(i)}.key`, message: problem }] : [],
      ),
    save: ({ values, changed, expectedVersion }) =>
      server.update(
        Object.fromEntries(
          changed.map((field) => [
            field,
            field === 'metadata'
              ? entriesToObject(values.metadata)
              : values[field as 'name' | 'description'],
          ]),
        ),
        expectedVersion,
      ),
    fetchLatest: () => server.get(),
    actorOf: (p) => ({ name: p.updated_by, at: p.updated_at }),
  });
  return (
    <DetailForm
      detail={detail}
      writePermission="products:write"
      entity="product"
      labelOf={(field) => LABELS[field] ?? LABELS.name!}
      actorOf={(p) => ({ name: p.updated_by, at: p.updated_at })}
    >
      <Card title="Basics" control={detail.form.control as never} fields={['name', 'description']}>
        <Fields />
      </Card>
      {withMetadata ? (
        <Card title="Metadata">
          <MetadataEditor
            control={detail.form.control as never}
            name="metadata"
            label={defineMessage({ key: 't.meta', source: 'Public metadata' })}
          />
        </Card>
      ) : null}
    </DetailForm>
  );
}

describe('merge rules (F25 8.5)', () => {
  const base = { name: 'a', description: 'x', tags: ['t'] };
  it('takes what only they changed and keeps what only I changed', () => {
    const result = threeWayMerge(
      base,
      { ...base, description: 'mine' },
      { ...base, name: 'theirs' },
    );
    expect(result.conflicts).toEqual([]);
    expect(result.autoMerged).toEqual(['name']);
    expect(result.merged).toMatchObject({ name: 'theirs', description: 'mine' });
  });
  it('conflicts only when both changed a field to different values', () => {
    expect(threeWayMerge(base, { ...base, name: 'm' }, { ...base, name: 't' }).conflicts).toEqual([
      'name',
    ]);
    expect(
      threeWayMerge(base, { ...base, name: 'same' }, { ...base, name: 'same' }).conflicts,
    ).toEqual([]);
  });
  it('merges collections row by row', () => {
    const rows = (a: string, b: string) => [
      { sku: 'A', price: a },
      { sku: 'B', price: b },
    ];
    const b0 = { variants: rows('1', '1') };
    const ok = threeWayMerge(
      b0,
      { variants: rows('2', '1') },
      { variants: rows('1', '3') },
      { variants: 'sku' },
    );
    expect(ok.conflicts).toEqual([]);
    expect(ok.merged.variants).toEqual(rows('2', '3'));
    const clash = threeWayMerge(
      b0,
      { variants: rows('2', '1') },
      { variants: rows('3', '1') },
      { variants: 'sku' },
    );
    expect(clash.conflicts).toEqual(['variants']);
  });
});

describe('API error mapping (F25 8.11)', () => {
  it('attaches field errors to rendered inputs and sends the rest to the summary', () => {
    const mapped = mapApiErrors(
      [
        {
          code: 'REQUIRED',
          message: 'Price is required',
          message_key: 'k',
          field: 'variants[2].price.amount',
        },
        { code: 'WEIRD', message: 'Odd', message_key: 'k', field: 'nowhere' },
        { code: 'INTERNAL', message: 'Boom', message_key: 'k' },
      ] as never,
      (path) => path === 'variants.2.price.amount',
    );
    expect(mapped.fields).toEqual([
      { name: 'variants.2.price.amount', message: 'Price is required' },
    ]);
    expect(mapped.form.map((e) => e.code)).toEqual(['WEIRD', 'INTERNAL']);
  });
});

describe('detail form (F25.6)', () => {
  it('shows the save bar when dirty, saves with expected_version and hides it again', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Has unsaved changes' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), ' 2');
    expect(screen.getByRole('region', { name: 'Unsaved changes' })).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Has unsaved changes' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    });
    expect(server.saves).toEqual([{ changes: { name: 'Shirt 2' }, expected: 5 }]);
  });

  it('Discard restores the loaded values', async () => {
    const user = userEvent.setup();
    await renderRoutes(<ProductForm server={new FakeProductServer()} />);
    await user.type(screen.getByLabelText('Name'), 'zzz');
    await user.click(screen.getByRole('button', { name: 'Discard' }));
    expect(screen.getByLabelText('Name')).toHaveValue('Shirt');
  });

  it('saves with Ctrl+S', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    await user.type(screen.getByLabelText('Name'), '!');
    await user.keyboard('{Control>}s{/Control}');
    await waitFor(() => {
      expect(server.saves).toHaveLength(1);
    });
  });

  it('AC-F25-05: navigating away from a dirty form asks, and leaves only after Discard changes', async () => {
    const user = userEvent.setup();
    await renderRoutes(<ProductForm server={new FakeProductServer()} />);
    await user.type(screen.getByLabelText('Name'), '!');
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    const dialog = await screen.findByRole('dialog', { name: 'You have unsaved changes' });
    await user.click(within(dialog).getByRole('button', { name: 'Stay' }));
    expect(screen.getByLabelText('Name')).toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    await user.click(await screen.findByRole('button', { name: 'Discard changes' }));
    expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
  });

  it('does not block a clean form', async () => {
    const user = userEvent.setup();
    await renderRoutes(<ProductForm server={new FakeProductServer()} />);
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
  });

  it('AC-F25-06: edits to different fields auto-merge without a dialog', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    // A saves the name (v6) while B has the form open at v5.
    server.external({ name: 'Shirt (A)' });
    await user.clear(screen.getByLabelText('Description'));
    await user.type(screen.getByLabelText('Description'), 'Cotton');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(server.product.version).toBe(7);
    });
    expect(server.product).toMatchObject({ name: 'Shirt (A)', description: 'Cotton' });
    expect(server.saves.map((s) => s.expected)).toEqual([5, 6]);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await screen.findByText('Merged changes from Ana.')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveValue('Shirt (A)');
  });

  it('AC-F25-07: both changing the name opens the conflict dialog with both names', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    server.external({ name: 'Their shirt' });
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'My shirt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: /This product was changed by Ana/ });
    expect(within(dialog).getByText('My shirt')).toBeInTheDocument();
    expect(within(dialog).getByText('Their shirt')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'Use theirs: Name' }));
    await user.click(within(dialog).getByRole('button', { name: 'Save merged' }));
    await waitFor(() => {
      expect(server.product.version).toBe(7);
    });
    expect(server.product.name).toBe('Their shirt');
    expect(server.saves.at(-1)?.expected).toBe(6);
  });

  it('keeps mine in the conflict dialog', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    server.external({ name: 'Their shirt' });
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'My shirt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Save merged' }));
    await waitFor(() => {
      expect(server.product.name).toBe('My shirt');
    });
  });

  it('discards my changes and reloads the latest', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    server.external({ name: 'Their shirt' });
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'My shirt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Discard my changes' }));
    await waitFor(() => {
      expect(screen.getByLabelText('Name')).toHaveValue('Their shirt');
    });
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
  });

  it('overwrites only after a confirmation naming the other editor', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    server.external({ name: 'Their shirt' }, 'Bo');
    await user.clear(screen.getByLabelText('Name'));
    await user.type(screen.getByLabelText('Name'), 'My shirt');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    const dialog = await screen.findByRole('dialog', { name: /changed by Bo/ });
    await user.click(within(dialog).getByRole('button', { name: 'Overwrite with mine' }));
    const confirm = await screen.findByRole('dialog', { name: 'Overwrite their changes?' });
    expect(within(confirm).getByText("This will replace Bo's changes.")).toBeInTheDocument();
    await user.click(within(confirm).getByRole('button', { name: 'Overwrite with mine' }));
    await waitFor(() => {
      expect(server.product.name).toBe('My shirt');
    });
  });

  it('validates with the contract schema, focuses the first error and announces it', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} />);
    await user.clear(screen.getByLabelText('Name'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Name is required')).toBeInTheDocument();
    expect(screen.getByLabelText('Name')).toHaveFocus();
    expect(screen.getByLabelText('Name')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('status', { name: '' })).toBeDefined();
    expect(await screen.findByText('1 errors. First: Name is required')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '1 errors' })).toBeInTheDocument();
    expect(screen.getByText('1 errors in this section')).toBeInTheDocument();
    expect(server.saves).toHaveLength(0);
  });

  it('puts an API field error on the input, and unmapped ones in the summary with the request id', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    server.failWith = apiError(422, [
      { code: 'ALREADY_EXISTS', message: 'Name is taken', field: 'name' },
      { code: 'INTERNAL', message: '' },
    ]);
    await renderRoutes(<ProductForm server={server} />);
    await user.type(screen.getByLabelText('Name'), '!');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Name is taken')).toBeInTheDocument();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Something went wrong (INTERNAL). Request ID req_9');
    expect(screen.getByLabelText('Name')).toHaveFocus();
  });

  it('is view-only without the write permission: banner, no save bar, no unsaved guard', async () => {
    const user = userEvent.setup();
    await renderRoutes(<ProductForm server={new FakeProductServer()} />, ['products:read']);
    expect(screen.getByText('You have view-only access.')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Name'), '!');
    expect(screen.queryByRole('region', { name: 'Unsaved changes' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('link', { name: 'Other page' }));
    expect(await screen.findByText('Elsewhere')).toBeInTheDocument();
  });

  it('has no axe violations', async () => {
    const view = await renderRoutes(<ProductForm server={new FakeProductServer()} withMetadata />);
    expect(await violations(view.container)).toEqual([]);
  });
});

describe('metadata editor (12.10)', () => {
  it('adds, validates live, blocks the save on duplicates and saves the object', async () => {
    const user = userEvent.setup();
    const server = new FakeProductServer();
    await renderRoutes(<ProductForm server={server} withMetadata />);
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    const keys = screen.getAllByRole('textbox', { name: 'Key' });
    const values = screen.getAllByRole('textbox', { name: 'Value' });
    await user.type(keys[0]!, 'erp');
    await user.type(values[0]!, '42');
    await user.type(keys[1]!, 'erp');
    expect(await screen.findByText('Key already exists')).toBeInTheDocument();
    expect(screen.getByText('2 of 100 keys · 8 of 65536 bytes')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(server.saves).toHaveLength(0);
    await user.clear(keys[1]!);
    await user.type(keys[1]!, 'flag');
    await user.click(screen.getAllByRole('checkbox', { name: 'JSON' })[1]!);
    const jsonValue = () => screen.getAllByRole('textbox', { name: 'Value' })[1]!;
    await user.type(jsonValue(), 'tru');
    expect(await screen.findByText('Value is not valid JSON.')).toBeInTheDocument();
    await user.type(jsonValue(), 'e');
    await waitFor(() => {
      expect(screen.queryByText('Value is not valid JSON.')).not.toBeInTheDocument();
    });
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(server.saves).toHaveLength(1);
    });
    expect(server.saves[0]?.changes).toEqual({ metadata: { erp: '42', flag: true } });
  });

  it('locks app-namespaced keys', async () => {
    const server = new FakeProductServer();
    server.product.metadata = { 'app.erp.sync': 'on', note: 'x' };
    await renderRoutes(<ProductForm server={server} withMetadata />);
    const keys = screen.getAllByRole('textbox', { name: 'Key' });
    expect(keys[0]).toBeDisabled();
    expect(keys[1]).toBeEnabled();
    expect(screen.getByText('App erp')).toBeInTheDocument();
  });

  it('enforces the limits in the model', () => {
    const many = Array.from({ length: 101 }, (_, i) => ({
      key: `k${String(i)}`,
      value: '',
      json: false,
    }));
    expect(checkEntries(many).tooManyKeys).toBe(true);
    expect(checkEntries([{ key: 'k', value: 'x'.repeat(4097), json: false }]).rows[0]).toBe(
      'value_too_large',
    );
    expect(checkEntries([{ key: 'x'.repeat(129), value: '', json: false }]).rows[0]).toBe(
      'key_too_long',
    );
    expect(checkEntries([{ key: '', value: '', json: false }]).rows[0]).toBe('key_empty');
    const big = Array.from({ length: 20 }, (_, i) => ({
      key: `k${String(i)}`,
      value: 'x'.repeat(4000),
      json: false,
    }));
    expect(checkEntries(big).tooLarge).toBe(true);
  });
});
