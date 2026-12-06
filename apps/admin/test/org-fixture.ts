export const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status });

export const failure = (
  status: number,
  code: string,
  details?: Record<string, unknown>,
  field?: string,
) =>
  json(status, {
    errors: [
      {
        code,
        message: code,
        message_key: `errors.${code}`,
        ...(field ? { field } : {}),
        ...(details ? { details } : {}),
      },
    ],
    request_id: 'req_test',
    documentation_url: 'https://docs.test',
  });

export const page = (items: unknown[]) => ({
  items,
  page_info: {
    has_next_page: false,
    has_previous_page: false,
    start_cursor: null,
    end_cursor: null,
  },
});

export function member(id: string, name: string, overrides: Record<string, unknown> = {}) {
  const { has_mfa: hasMfa = true, ...rest } = overrides;
  return {
    id,
    user: {
      id: `usr_${id}`,
      email: `${name.toLowerCase().replace(/\W+/g, '.')}@acme.test`,
      full_name: name,
      avatar_url: null,
      has_mfa: hasMfa,
      sso_linked: false,
    },
    status: 'active',
    source: 'invitation',
    org_role: { id: 'rol_admin', key: 'admin', name: 'Admin' },
    store_access: [],
    title: null,
    note: null,
    outside_allowed_domains: false,
    suspended_at: null,
    suspended_reason: null,
    last_active_at: null,
    joined_at: '2026-01-01T00:00:00.000Z',
    version: 3,
    ...rest,
  };
}

export function role(id: string, name: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    level: 'org',
    key: null,
    is_system: false,
    name,
    description: null,
    color: null,
    has_super_access: false,
    system_version: null,
    assignment_count: 0,
    permission_codes: ['org.members:read'],
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    version: 1,
    ...overrides,
  };
}

export type Recorded = { url: string; method: string; body?: Record<string, unknown> | undefined };

export function recorder() {
  const requests: Recorded[] = [];
  return {
    requests,
    record(url: string, init?: RequestInit) {
      requests.push({
        url,
        method: init?.method ?? 'GET',
        body: init?.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined,
      });
      return requests[requests.length - 1];
    },
  };
}
