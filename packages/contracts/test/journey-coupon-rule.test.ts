// F19 BR-F19-172: publishing is blocked when an email shows a discount code that not every path to
// it has issued.
import { describe, expect, it } from 'vitest';
import {
  validateJourney,
  type JourneyDefinition,
  type JourneyFacts,
  type JourneyGraph,
  type TemplateFacts,
} from '../src/index.js';

const template = (shows: Partial<TemplateFacts>): TemplateFacts => ({
  channel: 'email',
  kind: 'message',
  published: true,
  requiredObjects: [],
  couponKeys: [],
  showsLastCoupon: false,
  ...shows,
});

const facts: JourneyFacts = {
  templates: new Map([
    ['plain', template({})],
    ['last', template({ showsLastCoupon: true, requiredObjects: ['coupon'] })],
    ['keyed', template({ couponKeys: ['code_a'], requiredObjects: ['coupons'] })],
  ]),
  vouchers: new Map([['dsc_1', { usable: true }]]),
  verifiedSenders: new Set(),
  audiences: new Set(),
  emailConfigured: true,
  production: false,
};

type Step = [id: string, type: string, config?: Record<string, unknown>];
type Link = [from: string, port: string, to: string];

const email = (id: string, template_id: string): Step => [id, 'send_email', { template_id }];
const code = (id: string, extra: Record<string, unknown> = {}): Step => [
  id,
  'issue_coupon',
  { voucher_id: 'dsc_1', validity_days: 7, ...extra },
];
const check = (id: string): Step => [
  id,
  'condition',
  {
    conditions: {
      type: 'group',
      op: 'and',
      conditions: [{ type: 'attribute', path: 'orders_count', operator: 'eq', value: 0 }],
    },
  },
];

function missing(steps: Step[], links: Link[]) {
  const graph: JourneyGraph = {
    schema_version: 1,
    nodes: [
      { id: 'start', type: 'trigger', config: {} },
      ...steps.map(([id, type, config]) => ({ id, type, config: config ?? {} })),
    ],
    edges: links.map(([from, port, to]) => ({ from, port, to })),
  };
  const definition: JourneyDefinition = {
    trigger_config: { type: 'event', event: 'checkout.abandoned', where: [], channel_ids: [] },
    entry_filter: null,
    exit_conditions: [],
    goal: null,
    graph,
    message_class: 'marketing',
    default_topic_id: 'stp_1',
  };
  return validateJourney(definition, facts)
    .errors.filter((problem) => problem.code === 'JRN_COUPON_MISSING')
    .map((problem) => [problem.node_id, problem.details?.['coupons']]);
}

describe('BR-F19-172 a shown code must be issued first', () => {
  it('blocks an email that reads `coupon` with no code step before it', () => {
    expect(missing([email('m1', 'last')], [['start', 'next', 'm1']])).toEqual([['m1', ['coupon']]]);
  });

  it('blocks `coupons.<key>` of a step that is not on the path', () => {
    expect(
      missing(
        [code('code_b'), email('m1', 'keyed')],
        [
          ['start', 'next', 'code_b'],
          ['code_b', 'next', 'm1'],
        ],
      ),
    ).toEqual([['m1', ['coupons.code_a']]]);
  });

  it('accepts both forms after the code step, and an email without a code anywhere', () => {
    expect(
      missing(
        [email('m0', 'plain'), code('code_a'), email('m1', 'last'), email('m2', 'keyed')],
        [
          ['start', 'next', 'm0'],
          ['m0', 'next', 'code_a'],
          ['code_a', 'next', 'm1'],
          ['m1', 'next', 'm2'],
        ],
      ),
    ).toEqual([]);
  });

  it('blocks an email where only one of the paths that meet issued a code', () => {
    expect(
      missing(
        [check('k'), code('code_a'), email('m1', 'last')],
        [
          ['start', 'next', 'k'],
          ['k', 'true', 'code_a'],
          ['k', 'false', 'm1'],
          ['code_a', 'next', 'm1'],
        ],
      ),
    ).toEqual([['m1', ['coupon']]]);
  });

  it('accepts `coupon`, not `coupons.<key>`, when the paths issue different codes', () => {
    const steps = [check('k'), code('code_a'), code('code_b')];
    const links: Link[] = [
      ['start', 'next', 'k'],
      ['k', 'true', 'code_a'],
      ['k', 'false', 'code_b'],
      ['code_a', 'next', 'm1'],
      ['code_b', 'next', 'm1'],
    ];
    expect(missing([...steps, email('m1', 'last')], links)).toEqual([]);
    expect(missing([...steps, email('m1', 'keyed')], links)).toEqual([['m1', ['coupons.code_a']]]);
  });

  it('has no code on the `limited` and `failure` paths', () => {
    expect(
      missing(
        [code('code_a'), email('m1', 'last'), email('m2', 'last'), email('m3', 'last')],
        [
          ['start', 'next', 'code_a'],
          ['code_a', 'next', 'm1'],
          ['code_a', 'limited', 'm2'],
          ['code_a', 'failure', 'm3'],
        ],
      ),
    ).toEqual([
      ['m2', ['coupon']],
      ['m3', ['coupon']],
    ]);
  });

  it('counts an unconnected `limited` as a path without a code only when codes are limited', () => {
    const links: Link[] = [
      ['start', 'next', 'code_a'],
      ['code_a', 'next', 'm1'],
    ];
    expect(missing([code('code_a'), email('m1', 'last')], links)).toEqual([]);
    expect(
      missing([code('code_a', { min_days_between_codes: 90 }), email('m1', 'last')], links),
    ).toEqual([['m1', ['coupon']]]);
  });
});
