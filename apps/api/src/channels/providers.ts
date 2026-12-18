import { ApiError } from '@commerce/contracts';
import type { ChannelReadinessContributor, ReadinessCheck } from './ports.js';
import type { ChannelRow } from './present.js';

/** What a provider needs to propose defaults before the channel exists (§8.3 `defaults_for`). */
export type ProviderDefaultsContext = {
  channelType: ChannelRow['channel_type'];
  defaultCountry: string;
  currencyCode: string;
  storeSettings: Record<string, unknown>;
};

export type SettingsValues = Record<string, unknown>;

export type DeleteBlocker = { code: string; count: number; message: string };

/** The blockers of §8.4 that need a migration target; the rest go with the channel. */
export const MIGRATION_BLOCKERS = ['HAS_ORDERS', 'HAS_CHECKOUTS', 'HAS_TRANSACTIONS'];

/**
 * A module's per-channel rows (F05 §8.3). F10, F12, F15, F16 and F18 each own one table with exactly
 * one row per channel (`isOneToOne`); modules with channel-scoped rows of their own (listings,
 * price lists, zones…) register the subset `clone`, `onCurrencyChanged`, `deleteBlockers`, `delete`.
 * All methods run inside the operation's transaction, so a provider that throws undoes the channel.
 */
export interface ChannelSettingsProvider {
  /** The table, e.g. `channel_tax_config`; the key of `settings_overrides`. */
  readonly table: string;
  /** Owning module, `F10`…`F18`; fixes the order in which the 1:1 providers run. */
  readonly module: string;
  readonly isOneToOne: boolean;
  defaultsFor?(context: ProviderDefaultsContext): Promise<SettingsValues> | SettingsValues;
  /** MUST insert exactly one row; an `ApiError` aborts the channel create. */
  create?(channel: ChannelRow, values: SettingsValues): Promise<void>;
  clone?(source: ChannelRow, target: ChannelRow): Promise<void>;
  onCurrencyChanged?(
    channel: ChannelRow,
    change: { from: string; to: string; strategy: string; rate?: number },
  ): Promise<void>;
  deleteBlockers?(channel: ChannelRow): Promise<DeleteBlocker[]>;
  migrate?(from: ChannelRow, to: ChannelRow, batch: number): Promise<number>;
  delete?(channel: ChannelRow): Promise<void>;
  /** The id of the channel's row, for the `settings` map of the channel resource. */
  reference?(channelId: string): Promise<string | null>;
  /** Activation checks of this module (BR-F05-17). */
  readiness?(channel: ChannelRow): Promise<ReadinessCheck[]>;
}

/** The order of the 1:1 providers in `channel.create` (§8.2). */
const MODULE_ORDER = ['F10', 'F12', 'F15', 'F16', 'F18'];

function rank(module: string): number {
  const at = MODULE_ORDER.indexOf(module);
  return at === -1 ? MODULE_ORDER.length : at;
}

/** Puts the field of a provider's error under `settings_overrides.<table>` (AC-F05-06). */
function prefixed(table: string, error: unknown): unknown {
  if (!(error instanceof ApiError)) return error;
  const prefix = `settings_overrides.${table}`;
  return new ApiError(
    error.items.map((item) => ({
      code: item.code,
      field: item.field === undefined ? prefix : `${prefix}.${item.field}`,
      message: item.message,
      messageKey: item.message_key,
      ...(item.params ? { params: item.params } : {}),
      ...(item.details ? { details: item.details } : {}),
    })),
    { status: error.status },
  );
}

export class ChannelSettingsRegistry {
  private readonly providers: ChannelSettingsProvider[] = [];

  register(provider: ChannelSettingsProvider): this {
    if (this.providers.some((existing) => existing.table === provider.table)) {
      throw new Error(`Channel settings provider ${provider.table} is already registered.`);
    }
    if (provider.isOneToOne && provider.create === undefined) {
      throw new Error(`Channel settings provider ${provider.table} must implement create.`);
    }
    this.providers.push(provider);
    return this;
  }

  list(): readonly ChannelSettingsProvider[] {
    return this.providers;
  }

  /** The 1:1 providers in the order of §8.2. */
  oneToOne(): ChannelSettingsProvider[] {
    return this.providers
      .map((provider, index) => ({ provider, index }))
      .filter(({ provider }) => provider.isOneToOne)
      .sort((a, b) => rank(a.provider.module) - rank(b.provider.module) || a.index - b.index)
      .map(({ provider }) => provider);
  }

  has(table: string): boolean {
    return this.oneToOne().some((provider) => provider.table === table);
  }

  /** What each 1:1 provider would start with, for the wizard. */
  async defaults(context: ProviderDefaultsContext) {
    const out: { table: string; module: string; defaults: SettingsValues }[] = [];
    for (const provider of this.oneToOne()) {
      out.push({
        table: provider.table,
        module: provider.module,
        defaults: (await provider.defaultsFor?.(context)) ?? {},
      });
    }
    return out;
  }

  /** `settings_overrides` keys with no registered 1:1 provider. */
  unknownTables(overrides: Record<string, unknown>): string[] {
    return Object.keys(overrides).filter((table) => !this.has(table));
  }

  /** Creates the 1:1 rows, defaults merged with the caller's overrides. */
  async create(
    channel: ChannelRow,
    context: ProviderDefaultsContext,
    overrides: Record<string, SettingsValues>,
  ): Promise<void> {
    for (const provider of this.oneToOne()) {
      try {
        const defaults = (await provider.defaultsFor?.(context)) ?? {};
        await provider.create?.(channel, { ...defaults, ...(overrides[provider.table] ?? {}) });
      } catch (error) {
        throw prefixed(provider.table, error);
      }
    }
  }

  /** Environment clone and "duplicate channel": every provider that can clone. */
  async clone(source: ChannelRow, target: ChannelRow): Promise<void> {
    for (const provider of this.providers) await provider.clone?.(source, target);
  }

  async references(channelId: string): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const provider of this.oneToOne()) {
      const id = await provider.reference?.(channelId);
      if (id) out[provider.table] = id;
    }
    return out;
  }

  /** The activation checks of every registered provider, for `ChannelsModule`. */
  readiness(): ChannelReadinessContributor {
    return {
      check: async (channel) => {
        const checks: ReadinessCheck[] = [];
        for (const provider of this.providers)
          checks.push(...((await provider.readiness?.(channel)) ?? []));
        return checks;
      },
    };
  }
}

/** Where assigned warehouses (F10), shipping zones (F17) and payment methods (F16) are stored. */
export interface ChannelAssignments {
  /** Ids the module accepts for the channel; throws an `ApiError` with the field for bad ones. */
  warehouses?(channel: ChannelRow, ids: readonly string[]): Promise<void>;
  shippingZones?(channel: ChannelRow, ids: readonly string[]): Promise<void>;
  paymentMethods?(channel: ChannelRow, ids: readonly string[]): Promise<void>;
}

/** Copies listings into a new channel (F05.5 / F07); returns the bulk operation id. */
export interface ChannelListingCopier {
  copy(
    source: ChannelRow,
    target: ChannelRow,
    options: { publishState?: string },
  ): Promise<string | null>;
}
export class NoListingCopier implements ChannelListingCopier {
  copy(): Promise<null> {
    return Promise.resolve(null);
  }
}
