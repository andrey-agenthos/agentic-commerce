import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  shippingPackageDelete,
  shippingPackageSetDefault,
  shippingPackageUpdate,
  type ShippingPackage,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MoreHorizontal } from 'lucide-react';
import { useState } from 'react';
import { useAccess } from '../../../shared/access';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  EmptyPanel,
  ErrorPanel,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Switch,
} from '../../../shared/ui';
import { packagesQuery } from '../api/queries';
import { PackageDialog } from '../components/package-dialog';
import { useEnvironment } from '../hooks/use-environment';
import {
  PACKAGE_PRESETS,
  packageToValues,
  presetToValues,
  type PackageValues,
} from '../lib/package-form';
import { packageMessages as m } from '../lib/package-messages';

type Editing = { pkg: ShippingPackage | null; initial: PackageValues };

/** `Settings › Shipping › Packages` (F17 §12.6): the boxes the store ships in. */
export function PackagesPage() {
  const t = useT();
  const format = useFormat();
  const queryClient = useQueryClient();
  const { can } = useAccess();
  const writable = can('shipping:write');
  const { api, client, environmentId } = useEnvironment();
  const { data, error, refetch } = useQuery(packagesQuery(api, environmentId));
  const packages = data?.items ?? [];
  const [editing, setEditing] = useState<Editing | null>(null);
  const [deleting, setDeleting] = useState<ShippingPackage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const open = (pkg: ShippingPackage | null, initial: PackageValues) => {
    setEditing({ pkg, initial });
  };

  const run = async (action: () => Promise<unknown>) => {
    setProblem(null);
    try {
      await action();
      await queryClient.invalidateQueries({ queryKey: ['shipping_package.list'] });
    } catch (error) {
      setProblem(error instanceof ApiRequestError ? error.message : String(error));
    }
  };

  const sides = (value: { length_mm: string; width_mm: string; height_mm: string }) =>
    t(m.sides, {
      l: format.number(value.length_mm),
      w: format.number(value.width_mm),
      h: format.number(value.height_mm),
    });

  const actions = writable ? (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button>{t(m.quickAdd)}</Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {PACKAGE_PRESETS.map((preset) => (
            <DropdownMenuItem
              key={preset.key}
              onSelect={() => {
                open(null, presetToValues(preset, t(m.presets[preset.key])));
              }}
            >
              {t(m.presets[preset.key])}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Button
        variant="primary"
        onClick={() => {
          open(null, packageToValues(null));
        }}
      >
        {t(m.add)}
      </Button>
    </>
  ) : null;

  const defaultId = packages.find((pkg) => pkg.is_default)?.id ?? '';

  return (
    <>
      <PageHeader title={t(m.title)} actions={actions} />
      <div className="surface-card m-6 flex flex-col gap-4 overflow-x-auto p-5">
        {problem ? (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        ) : null}
        {error ? (
          <ErrorPanel
            error={error}
            onRetry={() => {
              void refetch();
            }}
          />
        ) : null}
        {data && packages.length === 0 ? (
          <EmptyPanel title={t(m.emptyTitle)} body={t(m.emptyBody)} actions={actions} />
        ) : null}
        {packages.length > 0 ? (
          <RadioGroup
            value={defaultId}
            onValueChange={(id) => {
              void run(() => callOperation(client, shippingPackageSetDefault, { id }));
            }}
            disabled={!writable}
            className="block"
          >
            <table className="w-full text-sm">
              <thead>
                <tr className="text-muted-fg border-border border-b text-left text-xs">
                  <th className="py-2 font-medium">{t(m.columns.name)}</th>
                  <th className="py-2 font-medium">{t(m.columns.type)}</th>
                  <th className="py-2 font-medium">{t(m.columns.inner)}</th>
                  <th className="py-2 font-medium">{t(m.columns.outer)}</th>
                  <th className="py-2 text-right font-medium">{t(m.columns.tare)}</th>
                  <th className="py-2 text-right font-medium">{t(m.columns.maxWeight)}</th>
                  <th className="py-2 font-medium">{t(m.columns.codes)}</th>
                  <th className="py-2 font-medium">{t(m.columns.isDefault)}</th>
                  <th className="py-2 font-medium">{t(m.columns.active)}</th>
                  <th className="py-2 font-medium">
                    <span className="sr-only">{t(m.columns.actions)}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {packages.map((pkg) => (
                  <tr key={pkg.id} className="border-border h-11 border-b">
                    <td className="font-medium">{pkg.name}</td>
                    <td>{t(m.types[pkg.type])}</td>
                    <td className="num">{sides(pkg.inner)}</td>
                    <td className="num text-muted-fg">
                      {pkg.outer ? sides(pkg.outer) : t(m.outerFromWall)}
                    </td>
                    <td className="num text-right">
                      {t(m.grams, { grams: format.number(pkg.tare_weight_grams) })}
                    </td>
                    <td className="num text-right">
                      {pkg.max_weight_grams
                        ? t(m.grams, { grams: format.number(pkg.max_weight_grams) })
                        : null}
                    </td>
                    <td>
                      <span className="flex flex-wrap gap-1">
                        {Object.entries(pkg.carrier_package_codes).map(([carrier, code]) => (
                          <span
                            key={carrier}
                            className="bg-subtle num rounded px-1.5 py-0.5 text-xs"
                          >
                            {t(m.code, { carrier, code })}
                          </span>
                        ))}
                      </span>
                    </td>
                    <td>
                      <RadioGroupItem
                        value={pkg.id}
                        aria-label={t(m.makeDefault, { name: pkg.name })}
                      />
                    </td>
                    <td>
                      <Switch
                        checked={pkg.is_active}
                        disabled={!writable}
                        aria-label={t(m.activeToggle, { name: pkg.name })}
                        onCheckedChange={(checked) => {
                          void run(() =>
                            callOperation(client, shippingPackageUpdate, {
                              id: pkg.id,
                              is_active: checked,
                              expected_version: pkg.version,
                            }),
                          );
                        }}
                      />
                    </td>
                    <td className="text-right">
                      {writable ? (
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon"
                              aria-label={t(m.edit, { name: pkg.name })}
                              className="size-7"
                            >
                              <MoreHorizontal className="size-4" />
                            </Button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem
                              onSelect={() => {
                                open(pkg, packageToValues(pkg));
                              }}
                            >
                              {t(m.edit, { name: pkg.name })}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              destructive
                              onSelect={() => {
                                setDeleting(pkg);
                              }}
                            >
                              {t(m.remove, { name: pkg.name })}
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </RadioGroup>
        ) : null}
      </div>
      {editing ? (
        <PackageDialog
          open
          onOpenChange={(next) => {
            if (!next) setEditing(null);
          }}
          editing={editing.pkg}
          initial={editing.initial}
        />
      ) : null}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        title={t(m.removeTitle)}
        body={t(m.removeBody, { name: deleting?.name ?? '' })}
        confirmLabel={t(m.removeConfirm)}
        destructive
        onConfirm={() => {
          const target = deleting;
          setDeleting(null);
          if (target) {
            void run(() => callOperation(client, shippingPackageDelete, { id: target.id }));
          }
        }}
      />
    </>
  );
}
