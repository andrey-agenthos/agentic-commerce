import { QueryClient } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState, type ReactElement } from 'react';
import { describe, expect, it } from 'vitest';
import { Providers } from '../src/app/providers';
import { ImageField } from '../src/shared/inputs';
import { DataTable, DataTableGroup } from '../src/shared/list';
import { ColorPicker } from '../src/shared/ui';

function renderWith(ui: ReactElement) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<Providers queryClient={queryClient}>{ui}</Providers>);
}

describe('ColorPicker', () => {
  function Host() {
    const [value, setValue] = useState('#2563EB');
    return <ColorPicker label="Accent" aria-label="Accent" value={value} onChange={setValue} />;
  }

  it('picks a suggestion, moves with the keyboard and takes a pasted hex without #', async () => {
    const user = userEvent.setup();
    renderWith(<Host />);
    const field = screen.getByRole('textbox', { name: 'Accent' });
    await user.click(screen.getByRole('button', { name: 'Pick a colour: Accent' }));
    const presets = await screen.findByRole('list', { name: 'Suggested colours' });
    await user.click(within(presets).getByRole('button', { name: '#DC2626' }));
    expect(field).toHaveValue('#DC2626');
    screen.getByRole('slider', { name: 'Hue' }).focus();
    await user.keyboard('{ArrowRight}');
    expect(field).not.toHaveValue('#DC2626');
    await user.keyboard('{Escape}');
    await user.clear(field);
    await user.type(field, '16A34A');
    expect(field).toHaveValue('#16A34A');
  });
});

describe('ImageField', () => {
  const client = { baseUrl: '', fetch: () => Promise.reject(new Error('offline')) };

  it('names the tile, says the smallest size and offers the library', () => {
    renderWith(
      <ImageField
        label="Logo"
        client={client}
        value={null}
        onChange={() => undefined}
        disabled={false}
        minWidth={512}
        minHeight={512}
      />,
    );
    const group = screen.getByRole('group', { name: 'Logo' });
    expect(within(group).getByRole('button', { name: 'Logo: Choose image' })).toBeEnabled();
    expect(within(group).getByText(/512/)).toBeInTheDocument();
    expect(within(group).getByRole('button', { name: 'Library' })).toBeInTheDocument();
  });

  it('ignores a dropped file when it is read-only', () => {
    renderWith(
      <ImageField label="Logo" client={client} value={null} onChange={() => undefined} disabled />,
    );
    const tile = screen.getByRole('button', { name: 'Logo: Choose image' });
    const file = new File(['x'], 'logo.png', { type: 'image/png' });
    // Not prevented: the field did not take the drop.
    expect(fireEvent.drop(tile, { dataTransfer: { files: [file] } })).toBe(true);
    expect(screen.queryByRole('progressbar')).toBeNull();
  });
});

describe('DataTable', () => {
  it('shows groups and the count, or the empty state', () => {
    const table = (count: number) => (
      <DataTable label="Reasons" count={count} empty={<p>Nothing yet</p>}>
        <DataTableGroup label="Returns" columns={1}>
          <tr>
            <td>Too small</td>
          </tr>
        </DataTableGroup>
      </DataTable>
    );
    const view = renderWith(table(1));
    const group = within(screen.getByRole('table', { name: 'Reasons' })).getByRole('rowgroup', {
      name: 'Returns',
    });
    expect(within(group).getByText('Too small')).toBeInTheDocument();
    expect(screen.getByText('1 item')).toBeInTheDocument();
    view.unmount();
    renderWith(table(0));
    expect(screen.getByText('Nothing yet')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });
});
