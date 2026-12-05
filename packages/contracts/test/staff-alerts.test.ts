import { describe, expect, it } from 'vitest';
import {
  STAFF_ALERT_CATALOG,
  compareDecimal,
  defaultPreference,
  resolveRecipients,
  staffAlertType,
  type AlertMember,
  type EffectivePreference,
} from '../src/staff-alerts.js';

const requireAlertType = (key: string) => {
  const type = staffAlertType(key);
  if (!type) throw new Error(`Unknown staff alert type ${key}`);
  return type;
};

const member = (
  userId: string,
  channelIds: string[] | null,
  permissions = ['orders:read'],
): AlertMember => ({
  userId,
  permissions: new Set(permissions),
  channelIds,
});

describe('staff alert catalog (F05 §5.14.1)', () => {
  it('has unique keys and a permission or an owner for every alert', () => {
    const keys = STAFF_ALERT_CATALOG.map((entry) => entry.key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const entry of STAFF_ALERT_CATALOG) {
      expect(entry.permission !== null || entry.ownerOnly).toBe(true);
    }
    expect(staffAlertType('order.new')?.defaults).toEqual({ in_app: true, email: false });
  });
});

describe('recipient resolver (F05 §8.9)', () => {
  const event = { channelId: 'eu', data: { total: '120.00' } };

  it('routes nothing to a user restricted to another channel (AC-F05-23)', () => {
    const out = resolveRecipients({
      alertType: 'order.new',
      event,
      members: [member('u-pl', ['pl']), member('u-all', null), member('u-eu', ['eu'])],
      preferences: new Map(),
    });
    expect(out.map((r) => r.userId)).toEqual(['u-all', 'u-eu']);
    expect(out.every((r) => r.in_app && !r.send_email)).toBe(true);
  });

  it('skips members without the permission, muted members and the wrong channel filter', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    const prefs = new Map<string, EffectivePreference>([
      [
        'muted',
        {
          ...defaultPreference(requireAlertType('order.new')),
          muted_until: new Date('2026-12-05T12:00:00Z'),
        },
      ],
      ['filtered', { ...defaultPreference(requireAlertType('order.new')), channel_ids: ['pl'] }],
      [
        'expired',
        {
          ...defaultPreference(requireAlertType('order.new')),
          muted_until: new Date('2026-12-04T12:00:00Z'),
          email: true,
        },
      ],
    ]);
    const out = resolveRecipients({
      alertType: 'order.new',
      event,
      now,
      members: [
        member('muted', null),
        member('filtered', null),
        member('expired', null),
        member('nope', null, ['products:read']),
      ],
      preferences: prefs,
    });
    expect(out).toEqual([expect.objectContaining({ userId: 'expired', send_email: true })]);
  });

  it('applies the thresholds of the alert (min_total, rating, warehouses)', () => {
    const base = defaultPreference(requireAlertType('order.new'));
    const high = new Map([['a', { ...base, config: { min_total: '150.00' } }]]);
    expect(
      resolveRecipients({
        alertType: 'order.new',
        event,
        members: [member('a', null)],
        preferences: high,
      }),
    ).toEqual([]);
    expect(
      resolveRecipients({
        alertType: 'order.new',
        event: { ...event, data: { total: '1000.5' } },
        members: [member('a', null)],
        preferences: high,
      }),
    ).toHaveLength(1);
    const review = new Map([
      [
        'a',
        { ...defaultPreference(requireAlertType('review.submitted')), config: { max_rating: 2 } },
      ],
    ]);
    const reviewer = member('a', null, ['reviews:read']);
    expect(
      resolveRecipients({
        alertType: 'review.submitted',
        event: { data: { rating: 5 } },
        members: [reviewer],
        preferences: review,
      }),
    ).toEqual([]);
    expect(
      resolveRecipients({
        alertType: 'review.submitted',
        event: { data: { rating: 1 } },
        members: [reviewer],
        preferences: review,
      }),
    ).toHaveLength(1);
  });

  it('sends job alerts to the owner only and adds the extra recipients by email', () => {
    expect(
      resolveRecipients({
        alertType: 'export.ready',
        event: { ownerUserId: 'u2', data: {} },
        members: [member('u1', null, []), member('u2', null, [])],
        preferences: new Map(),
      }).map((r) => r.userId),
    ).toEqual(['u2']);
    const out = resolveRecipients({
      alertType: 'order.new',
      event,
      members: [],
      preferences: new Map(),
      extraRecipients: ['ops@example.com'],
    });
    expect(out).toEqual([
      {
        userId: null,
        email: 'ops@example.com',
        in_app: false,
        send_email: true,
        slack: null,
        delivery: 'immediate',
      },
    ]);
    expect(
      resolveRecipients({
        alertType: 'order.payment_failed',
        event,
        members: [],
        preferences: new Map(),
        extraRecipients: ['ops@example.com'],
      }),
    ).toEqual([]);
  });

  it('compares decimals exactly', () => {
    expect(compareDecimal('10', '9.99')).toBe(1);
    expect(compareDecimal('0.10', '0.1')).toBe(0);
    expect(compareDecimal('99.5', '100')).toBe(-1);
  });
});
