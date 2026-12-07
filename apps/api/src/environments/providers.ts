import { DbEnvironmentLocales } from '../channels/db-ports.js';
import { provisionMedia } from '../media/provisioning.js';
import { provisionStoreSettings } from '../store-settings/provisioning.js';
import { provisionInventory } from '../inventory/reasons.js';
import { layoutsProvider } from '../layouts/environment-data.js';
import { provisionTaxes } from '../taxes/provisioning.js';

/**
 * F02 §8.6: every module that owns environment-scoped tables registers a provider. F02.13 needs
 * `seed`; the other methods are declared so the clone, reset and purge slices (F02.14/F02.15/
 * F02.17) add them without changing the interface. Modules not built yet register nothing, and
 * their defaults appear when their slice adds the provider (91 rule 3).
 */
export type ProviderEnvironment = {
  id: string;
  organizationId: string;
  storeId: string;
  type: 'production' | 'staging' | 'development' | 'sandbox';
  regionCode: string;
  name: string;
};

export type SeedContext = {
  environment: ProviderEnvironment;
  store: { id: string; name: string };
  /** `operation.params`: `{ source: 'empty' | 'sample_data', sample_dataset? }`. */
  params: Record<string, unknown>;
};

export type EnvironmentDataProvider = {
  /** `F05.store_settings`: unique, used in `dependsOn`. */
  key: string;
  module: string;
  entityTypes: readonly string[];
  scopeGroup:
    'configuration' | 'catalog' | 'inventory' | 'discounts' | 'customers' | 'orders' | 'never';
  dependsOn?: readonly string[];
  /**
   * Defaults at provisioning. Runs inside `runInScope({ kind: 'environment' })`, in its own
   * transaction, and must be idempotent: a retried operation runs it again.
   */
  seed(context: SeedContext): Promise<void>;
  // Added by later slices: export/import (F02.17), reset (F02.14), purge (F02.14), promotion (F02.19).
};

export class ProviderRegistry {
  readonly #providers = new Map<string, EnvironmentDataProvider>();

  register(provider: EnvironmentDataProvider): this {
    if (this.#providers.has(provider.key)) {
      throw new Error(`Environment data provider "${provider.key}" is already registered.`);
    }
    this.#providers.set(provider.key, provider);
    return this;
  }

  /** Providers in dependency order (a provider after everything it depends on); throws on a cycle or an unknown key. */
  toposort(): EnvironmentDataProvider[] {
    const ordered: EnvironmentDataProvider[] = [];
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (key: string, path: string[]): void => {
      const provider = this.#providers.get(key);
      if (!provider)
        throw new Error(`Provider "${path.at(-1) ?? '?'}" depends on unknown "${key}".`);
      const seen = state.get(key);
      if (seen === 'done') return;
      if (seen === 'visiting')
        throw new Error(`Provider dependency cycle: ${[...path, key].join(' → ')}.`);
      state.set(key, 'visiting');
      for (const dependency of provider.dependsOn ?? []) visit(dependency, [...path, key]);
      state.set(key, 'done');
      ordered.push(provider);
    };
    for (const key of [...this.#providers.keys()].sort()) visit(key, []);
    return ordered;
  }
}

/** F05 §8.1: the one `store_settings` row of the environment, from the store's name and the region. */
export const storeSettingsProvider: EnvironmentDataProvider = {
  key: 'F05.store_settings',
  module: 'F05',
  entityTypes: ['store_settings'],
  scopeGroup: 'configuration',
  async seed({ environment, store }) {
    await provisionStoreSettings(
      { storeName: store.name, regionCode: environment.regionCode },
      new DbEnvironmentLocales(),
    );
  },
};

/** F09 §5.3, §5.10: media settings and the system folders. */
export const mediaProvider: EnvironmentDataProvider = {
  key: 'F09.media',
  module: 'F09',
  entityTypes: ['media_settings', 'asset_folder'],
  scopeGroup: 'configuration',
  async seed() {
    await provisionMedia();
  },
};

/** F12 §5.1, §5.3: the seeded tax classes and the tax configuration. */
export const taxesProvider: EnvironmentDataProvider = {
  key: 'F12.taxes',
  module: 'F12',
  entityTypes: ['tax_class', 'tax_class_country_rate', 'tax_configuration'],
  scopeGroup: 'configuration',
  dependsOn: ['F05.store_settings'],
  async seed() {
    await provisionTaxes();
  },
};

/** F10 §5.11: the ten built-in inventory adjustment reasons. */
export const inventoryProvider: EnvironmentDataProvider = {
  key: 'F10.inventory',
  module: 'F10',
  entityTypes: ['inventory_adjustment_reason'],
  scopeGroup: 'configuration',
  async seed() {
    await provisionInventory();
  },
};

/** The providers of the modules that exist. */
export function defaultProviders(): ProviderRegistry {
  return new ProviderRegistry()
    .register(storeSettingsProvider)
    .register(mediaProvider)
    .register(taxesProvider)
    .register(inventoryProvider)
    .register(layoutsProvider);
}
