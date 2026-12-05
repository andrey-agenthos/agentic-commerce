import { anyOf } from '@commerce/contracts';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import {
  AccessProvider,
  EditOnly,
  EditableValue,
  Gate,
  WriteScope,
  decideAccess,
  type AccessRule,
} from '../src/shared/access';
import { defineMessage } from '../src/shared/i18n';

const REFUND_BLOCKED = defineMessage({
  key: 'orders.refund.not_paid',
  source: 'Cannot refund: order not paid',
});

describe('decideAccess (BR-F25-10, BR-F25-11)', () => {
  const holds = ['orders:write'];

  it('hides what the user can never do', () => {
    expect(decideAccess({ permission: 'orders:write' }, [])).toEqual({ state: 'hidden' });
    expect(decideAccess({ permission: 'orders:write', channelAllowed: false }, holds)).toEqual({
      state: 'hidden',
    });
    expect(decideAccess({ plan: { entitled: false, upgradable: false } }, holds)).toEqual({
      state: 'hidden',
    });
  });

  it('hides before it disables: a missing permission wins over a blocker', () => {
    expect(
      decideAccess({ permission: 'orders:write', blockers: [{ message: REFUND_BLOCKED }] }, []),
    ).toEqual({ state: 'hidden' });
  });

  it('disables with the reasons when the user has the permission but the action is impossible now', () => {
    const decision = decideAccess(
      { permission: 'orders:write', blockers: [{ message: REFUND_BLOCKED }] },
      holds,
    );
    expect(decision).toEqual({ state: 'disabled', reasons: [{ message: REFUND_BLOCKED }] });
  });

  it('disables a feature outside the plan when there is an upgrade path', () => {
    const decision = decideAccess({ plan: { entitled: false, upgradable: true } }, holds);
    expect(decision.state).toBe('disabled');
  });

  it('enables otherwise, and accepts any/all expressions', () => {
    expect(decideAccess({}, [])).toEqual({ state: 'enabled' });
    expect(decideAccess({ permission: anyOf('a:read', 'b:read') }, ['b:read'])).toEqual({
      state: 'enabled',
    });
  });
});

function Action({ rule }: { rule: AccessRule }) {
  return (
    <Gate rule={rule}>
      {({ disabled, controlProps }) => (
        <button type="button" {...controlProps} onClick={() => !disabled && undefined}>
          Refund
        </button>
      )}
    </Gate>
  );
}

describe('Gate', () => {
  it('renders nothing when hidden', () => {
    render(
      <AccessProvider permissions={[]}>
        <Action rule={{ permission: 'orders:write' }} />
      </AccessProvider>,
    );
    expect(screen.queryByRole('button', { name: 'Refund' })).toBeNull();
  });

  it('keeps a disabled control focusable and describes it with the reason', () => {
    render(
      <AccessProvider permissions={['orders:write']}>
        <Action rule={{ permission: 'orders:write', blockers: [{ message: REFUND_BLOCKED }] }} />
      </AccessProvider>,
    );
    const button = screen.getByRole('button', { name: 'Refund' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAccessibleDescription('Cannot refund: order not paid');
    expect(button).toHaveAttribute('title', 'Cannot refund: order not paid');
  });

  it('renders a plain control when enabled', () => {
    render(
      <AccessProvider permissions={['orders:write']}>
        <Action rule={{ permission: 'orders:write' }} />
      </AccessProvider>,
    );
    expect(screen.getByRole('button', { name: 'Refund' })).not.toHaveAttribute('aria-disabled');
  });
});

function ProductForm() {
  return (
    <WriteScope writePermission="products:write">
      <label>
        Name
        <EditableValue value="Linen shirt">
          <input defaultValue="Linen shirt" />
        </EditableValue>
      </label>
      <EditableValue value={null}>
        <input aria-label="SKU" />
      </EditableValue>
      <EditOnly>
        <button type="button">Save</button>
      </EditOnly>
    </WriteScope>
  );
}

describe('read-only mode (BR-F25-12)', () => {
  it('replaces inputs with text and drops the save bar without the write permission', () => {
    render(
      <AccessProvider permissions={['products:read']}>
        <ProductForm />
      </AccessProvider>,
    );
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.getByText('Linen shirt')).toBeInTheDocument();
    expect(screen.getByText('—')).toBeInTheDocument();
  });

  it('renders the editable form with the write permission', () => {
    render(
      <AccessProvider permissions={['products:read', 'products:write']}>
        <ProductForm />
      </AccessProvider>,
    );
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Linen shirt');
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
