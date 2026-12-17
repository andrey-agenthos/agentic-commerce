import type { EffectivePreference, Order, SlackTarget } from '@commerce/contracts';
import { db, sql } from '@commerce/db';
import { computeGrant, type AssignmentRow } from '../access/grant.js';
import type { OperationContext } from '../gateway/handlers.js';

// Ports of the transactional notifications (slice F19.12): the F18 order an order notification
// renders, the staff members and their F05 alert preferences (BR-F19-102), and the F25 staff
// inbox and Slack delivery. Tests pass fakes.

/** F18 `order.get`, called in-process (bound by the module). */
export interface OrderSource {
  get(context: OperationContext, orderId: string): Promise<Order | null>;
}

export class LateBoundOrders implements OrderSource {
  #target: OrderSource | undefined;
  bind(target: OrderSource): void {
    this.#target ??= target;
  }
  get bound(): boolean {
    return this.#target !== undefined;
  }
  get(context: OperationContext, orderId: string): Promise<Order | null> {
    return this.#target ? this.#target.get(context, orderId) : Promise.resolve(null);
  }
}

export type StaffMember = {
  /** Raw user uuid. */
  userId: string;
  email: string;
  locale: string | null;
  /** Permission codes the member holds in the environment. */
  permissions: ReadonlySet<string>;
  /** The channels the member is restricted to (orders:read scope); null when not restricted. */
  channelIds: readonly string[] | null;
  roleIds: readonly string[];
};

/** Staff of the environment's organization with their effective F05 alert preferences. */
export interface StaffMemberDirectory {
  members(environment: { id: string; storeId: string; kind: string }): Promise<StaffMember[]>;
  /** Stored F05 preferences of one alert type, by raw user id (missing users: catalog defaults). */
  preferences(alertType: string): Promise<Map<string, EffectivePreference>>;
}

/**
 * Stand-in until F02 offers a member listing with effective permissions and F05 a preference
 * lookup by alert type: reads the active members, their role assignments (F02 §8.1 through the
 * pure `computeGrant`) and the `staff_notification_preference` rows of the environment. Runs in
 * the environment scope (organization tables are visible there). Recorded in F19 §16.1.
 */
export class DbStaffMemberDirectory implements StaffMemberDirectory {
  async members(environment: {
    id: string;
    storeId: string;
    kind: string;
  }): Promise<StaffMember[]> {
    const found = await db.execute<{
      member_id: string;
      user_id: string;
      email: string;
      locale: string | null;
    }>(sql`
      select m.id as member_id, u.id as user_id, u.email, u.locale
        from organization_member m join user_account u on u.id = m.user_account_id
       where m.status = 'active' and u.status = 'active'`);
    if (found.rows.length === 0) return [];
    const assignments = await db.execute<{
      id: string;
      member_id: string;
      scope_type: AssignmentRow['scope_type'];
      store_id: string | null;
      environment_id: string | null;
      environment_types: string[] | null;
      channel_ids: string[] | null;
      expires_at: string | Date | null;
      role_id: string;
      role_key: string | null;
      role_name: string;
      role_level: 'org' | 'store';
      has_super_access: boolean;
      codes: string[] | null;
    }>(sql`
      select a.id, a.member_id, a.scope_type, a.store_id, a.environment_id, a.environment_types,
             a.channel_ids, a.expires_at, r.id as role_id, r.key as role_key, r.name as role_name,
             r.level as role_level, r.has_super_access,
             (select array_agg(p.permission_code) from role_permission p where p.role_id = r.id) as codes
        from role_assignment a join role r on r.id = a.role_id`);
    const byMember = new Map<string, AssignmentRow[]>();
    const rolesOf = new Map<string, string[]>();
    for (const row of assignments.rows) {
      const list = byMember.get(row.member_id) ?? [];
      list.push({
        id: row.id,
        scope_type: row.scope_type,
        store_id: row.store_id,
        environment_id: row.environment_id,
        environment_types: row.environment_types,
        channel_ids: row.channel_ids,
        expires_at: row.expires_at ? new Date(row.expires_at) : null,
        role: {
          id: row.role_id,
          key: row.role_key,
          name: row.role_name,
          level: row.role_level,
          has_super_access: row.has_super_access,
          codes: row.codes ?? [],
        },
      });
      byMember.set(row.member_id, list);
      rolesOf.set(row.member_id, [...(rolesOf.get(row.member_id) ?? []), row.role_id]);
    }
    const now = new Date();
    const out: StaffMember[] = [];
    for (const member of found.rows) {
      const grant = computeGrant({
        assignments: byMember.get(member.member_id) ?? [],
        context: {
          environment: {
            id: environment.id,
            store_id: environment.storeId,
            type: environment.kind,
          },
        },
        now,
      });
      if (grant.size === 0) continue;
      const orders = grant.get('orders:read');
      out.push({
        userId: member.user_id,
        email: member.email,
        locale: member.locale,
        permissions: new Set(grant.keys()),
        channelIds: orders === undefined || orders === 'all' ? null : [...orders],
        roleIds: rolesOf.get(member.member_id) ?? [],
      });
    }
    return out;
  }

  async preferences(alertType: string): Promise<Map<string, EffectivePreference>> {
    const found = await db.execute<{
      user_id: string;
      in_app: boolean;
      email: boolean;
      slack: boolean;
      slack_target: SlackTarget | null;
      delivery: EffectivePreference['delivery'];
      channel_ids: string[] | null;
      config: Record<string, unknown>;
      muted_until: string | Date | null;
    }>(sql`
      select user_id, in_app, email, slack, slack_target, delivery, channel_ids, config, muted_until
        from staff_notification_preference where alert_type = ${alertType}`);
    return new Map(
      found.rows.map((row) => [
        row.user_id,
        {
          in_app: row.in_app,
          email: row.email,
          slack: row.slack,
          slack_target: row.slack_target,
          delivery: row.delivery,
          channel_ids: row.channel_ids,
          config: row.config,
          muted_until: row.muted_until ? new Date(row.muted_until) : null,
        },
      ]),
    );
  }
}

/** One staff notification for the F25 inbox or Slack. */
export type StaffInboxItem = {
  environmentId: string;
  notificationKey: string;
  delivery: 'in_app' | 'slack';
  /** Raw user uuid; null for a Slack channel post. */
  userId: string | null;
  slack: SlackTarget | { channel: string } | null;
  title: string;
  body: string;
  /** Subject of the notification (`ord_…`), for the inbox link. */
  subjectId: string | null;
  idempotencyKey: string;
};

/** F25 staff inbox and Slack delivery. Not built: the default drops the items and says so. */
export interface StaffInbox {
  deliver(item: StaffInboxItem): Promise<boolean>;
}
export class NoStaffInbox implements StaffInbox {
  deliver(): Promise<boolean> {
    return Promise.resolve(false);
  }
}
