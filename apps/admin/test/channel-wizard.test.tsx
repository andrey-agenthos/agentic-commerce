import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { CHANNEL } from './channel-fixture';
import { renderDashboard } from './dashboard-fixture';

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

type Sent = { method: string; url: string; body: Record<string, unknown> };

function render(path: string, options: { failWith?: { field: string; message: string } } = {}) {
  const sent: Sent[] = [];
  const view = renderDashboard(path, {
    permissions: ['channels:read', 'channels:write'],
    handle: (url, init) => {
      if (!url.startsWith('/env/api/channel')) return undefined;
      if (url.startsWith('/env/api/channel/settings-defaults')) {
        return json(200, {
          providers: [
            {
              table: 'channel_tax_config',
              module: 'F12',
              defaults: { display_gross_prices: true },
            },
          ],
          assignments: { warehouses: false, shipping_zones: false, payment_methods: false },
        });
      }
      if (init?.method === 'POST') {
        sent.push({
          method: 'POST',
          url,
          body: init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {},
        });
        if (options.failWith) {
          return json(422, {
            errors: [
              {
                code: 'INVALID',
                field: options.failWith.field,
                message: options.failWith.message,
                message_key: 'x',
              },
            ],
            request_id: 'r',
            documentation_url: 'd',
          });
        }
        return json(201, { ...CHANNEL, bulk_operation_id: null, activation: null });
      }
      return json(200, CHANNEL);
    },
  });
  return { ...view, sent };
}

const NEW = '/demo/webshop/production/settings/channels/new';

describe('channel create wizard (AC-F05-05, F05 §12.9)', () => {
  it('walks the steps and creates the channel with what was entered', async () => {
    const user = userEvent.setup();
    const { sent } = render(NEW);
    await user.click(await screen.findByRole('button', { name: 'B2B / wholesale' }));
    await user.type(screen.getByLabelText('Name'), 'Bosnia shop');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Currency'), 'bam');
    await user.type(screen.getByLabelText('Countries'), 'ba');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByText('Starting settings of channel_tax_config')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByLabelText('Activate the channel when it is created'));
    await user.click(screen.getByRole('button', { name: 'Create channel' }));
    expect(await screen.findByRole('heading', { name: 'Bosnia shop' })).toBeInTheDocument();
    expect(sent[0]?.body).toMatchObject({
      name: 'Bosnia shop',
      channel_type: 'b2b',
      currency_code: 'BAM',
      countries: ['BA'],
      activate: true,
    });
  });

  it('asks for the required fields before moving on', async () => {
    const user = userEvent.setup();
    render(NEW);
    await user.click(await screen.findByRole('button', { name: 'Next' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('This field is required.');
  });

  it('returns to the step of the field an API error names', async () => {
    const user = userEvent.setup();
    render(NEW, {
      failWith: {
        field: 'settings_overrides.channel_tax_config.strategy',
        message: 'Unknown strategy',
      },
    });
    await user.type(await screen.findByLabelText('Name'), 'Shop');
    await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.type(await screen.findByLabelText('Currency'), 'BAM');
    await user.type(screen.getByLabelText('Countries'), 'BA');
    for (let i = 0; i < 3; i += 1) await user.click(screen.getByRole('button', { name: 'Next' }));
    await user.click(screen.getByRole('button', { name: 'Create channel' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Fix this in step 4');
    await waitFor(() => {
      expect(screen.getByText(/4\. Payments/).closest('li')).toHaveAttribute(
        'aria-current',
        'step',
      );
    });
  });
});

describe('duplicate channel', () => {
  it('asks for a name and opens the copy', async () => {
    const user = userEvent.setup();
    const { sent } = render('/demo/webshop/production/settings/channels/chn_1');
    await user.click(await screen.findByRole('button', { name: 'Duplicate' }));
    await user.type(
      await screen.findByLabelText('Name', { selector: '#channel-copy-name' }),
      'Copy',
    );
    await user.click(screen.getAllByRole('button', { name: 'Duplicate' }).at(-1) as HTMLElement);
    await waitFor(() => {
      expect(sent[0]?.url).toBe('/env/api/channel/chn_1/duplicate');
    });
    expect(sent[0]?.body).toMatchObject({ name: 'Copy' });
  });
});
