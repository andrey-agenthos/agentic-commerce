import { callOperation } from '@commerce/api-client';
import {
  loyaltyTierArchive,
  loyaltyTierCreate,
  loyaltyTierUpdate,
  type LoyaltyProgram,
  type LoyaltyTier,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState, type SubmitEvent } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { ImageField } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  ColorPicker,
  ConfirmDialog,
  Input,
  Sheet,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { loyaltyTiersQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { SelectorPicker } from './rule-selector';
import { TranslationsLink } from './translations-link';

const m = loyaltyMessages;

/**
 * F20 §12.6 tiers (part 1): the ladder by rank (cards and table), the tier editor with the
 * benefits that are stored now (free shipping flag, reach bonus, birthday points, early access
 * hours, custom perks) and archive. Ranks follow thresholds; there is no drag to reorder.
 */
export function TiersTab({
  environmentId,
  program,
  canWrite,
}: {
  environmentId: string;
  program: LoyaltyProgram;
  canWrite: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const tiers = useQuery(loyaltyTiersQuery(api, environmentId));
  const [editing, setEditing] = useState<LoyaltyTier | 'new' | null>(null);
  const [archiving, setArchiving] = useState<LoyaltyTier | null>(null);
  const items = tiers.data ?? [];

  const threshold = (tier: LoyaltyTier) =>
    t(m.tiers.metric[program.tier_metric], {
      value: format.number(Number(tier.threshold_value)),
    });

  return (
    <div className="flex flex-col gap-4" data-testid="loyalty-tiers">
      <p className="text-muted-fg text-sm">
        {t(m.tiers.summary, {
          metric: t(m.tiers.metricName[program.tier_metric]),
          period: t(m.tiers.period[program.tier_period]),
        })}
      </p>
      {canWrite && program.status !== 'archived' ? (
        <div>
          <Button
            onClick={() => {
              setEditing('new');
            }}
          >
            {items.length === 0 ? t(m.tiers.addBase) : t(m.tiers.add)}
          </Button>
        </div>
      ) : null}
      {items.length === 0 ? <p className="text-muted-fg text-sm">{t(m.tiers.empty)}</p> : null}
      {items.length > 0 ? (
        <ol className="flex flex-wrap gap-3" aria-label={t(m.tiers.ladder)}>
          {items.map((tier) => (
            <li
              key={tier.id}
              className="border-border flex min-w-40 flex-col gap-1 rounded-md border p-3"
              style={tier.color_hex ? { borderTopColor: tier.color_hex, borderTopWidth: 4 } : {}}
            >
              <span className="font-medium">{tier.name}</span>
              <span className="text-muted-fg text-xs">{threshold(tier)}</span>
              <span className="text-xs">
                {t(m.tiers.members, { count: format.number(tier.member_count) })}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
      {items.length > 0 ? (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.tiers.column.name)}</th>
              <th className="py-1 font-normal">{t(m.tiers.column.threshold)}</th>
              <th className="py-1 font-normal">{t(m.tiers.column.retention)}</th>
              <th className="py-1 font-normal">{t(m.tiers.column.multiplier)}</th>
              <th className="py-1 font-normal">{t(m.tiers.column.benefits)}</th>
              <th className="py-1 font-normal">{t(m.tiers.column.members)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {items.map((tier) => (
              <tr key={tier.id} className="border-border border-t">
                <td className="py-1.5">
                  {tier.name}
                  {tier.is_invite_only ? (
                    <span className="text-muted-fg ml-2 text-xs">{t(m.tiers.inviteOnly)}</span>
                  ) : null}
                </td>
                <td className="num py-1.5">{threshold(tier)}</td>
                <td className="num py-1.5">
                  {tier.retention_threshold_value === null
                    ? '—'
                    : format.number(Number(tier.retention_threshold_value))}
                </td>
                <td className="num py-1.5">
                  {t(m.tiers.multiplierValue, { value: tier.earn_multiplier })}
                </td>
                <td className="py-1.5">{benefitsOf(tier, t)}</td>
                <td className="num py-1.5">{format.number(tier.member_count)}</td>
                <td className="flex justify-end gap-1 py-1.5">
                  {canWrite ? (
                    <Button
                      onClick={() => {
                        setEditing(tier);
                      }}
                    >
                      {t(m.tiers.edit)}
                    </Button>
                  ) : null}
                  {canWrite && (tier.rank > 0 || items.length === 1) ? (
                    <Button
                      onClick={() => {
                        setArchiving(tier);
                      }}
                    >
                      {t(m.tiers.archive)}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {editing === null ? null : (
        <TierSheet
          environmentId={environmentId}
          currency={program.liability_currency}
          tier={editing === 'new' ? null : editing}
          first={items.length === 0}
          onClose={() => {
            setEditing(null);
          }}
        />
      )}
      <ConfirmDialog
        open={archiving !== null}
        onOpenChange={(open) => {
          if (!open) setArchiving(null);
        }}
        title={t(m.tiers.archiveTitle)}
        body={t(m.tiers.archiveBody)}
        confirmLabel={t(m.tiers.archive)}
        destructive
        onConfirm={() => {
          const id = archiving?.id;
          setArchiving(null);
          if (!id) return;
          void (async () => {
            try {
              await callOperation(client, loyaltyTierArchive, { id });
              await queryClient.invalidateQueries();
            } catch (error) {
              show({ message: problemOf(error).message ?? t(m.failed) });
            }
          })();
        }}
      />
    </div>
  );
}

function benefitsOf(tier: LoyaltyTier, t: ReturnType<typeof useT>): string {
  const benefits = tier.benefits;
  const parts = [
    ...(benefits.free_shipping?.enabled ? [t(m.tiers.benefit.freeShipping)] : []),
    ...(benefits.signup_bonus_on_reach
      ? [t(m.tiers.benefit.reachBonus, { points: benefits.signup_bonus_on_reach.points })]
      : []),
    ...(benefits.birthday_gift?.enabled
      ? [t(m.tiers.benefit.birthday, { points: benefits.birthday_gift.points })]
      : []),
    ...(benefits.early_access?.enabled
      ? [t(m.tiers.benefit.earlyAccess, { hours: benefits.early_access.hours_before })]
      : []),
    ...(benefits.custom_perks ?? []).map((perk) => perk.title),
  ];
  return parts.length === 0 ? '—' : parts.join(' · ');
}

/** The tier editor (side sheet). */
function TierSheet({
  environmentId,
  currency,
  tier,
  first,
  onClose,
}: {
  environmentId: string;
  currency: string;
  tier: LoyaltyTier | null;
  first: boolean;
  onClose: () => void;
}) {
  const t = useT();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const base = first || tier?.rank === 0;
  const benefits = tier?.benefits ?? {};
  const [name, setName] = useState(tier?.name ?? '');
  const [description, setDescription] = useState(tier?.description ?? '');
  const [threshold, setThreshold] = useState(base ? '0' : (tier?.threshold_value ?? ''));
  const [retention, setRetention] = useState(tier?.retention_threshold_value ?? '');
  const [inviteOnly, setInviteOnly] = useState(tier?.is_invite_only ?? false);
  const [multiplier, setMultiplier] = useState(tier?.earn_multiplier ?? '1');
  const [color, setColor] = useState(tier?.color_hex ?? '');
  const [freeShipping, setFreeShipping] = useState(benefits.free_shipping?.enabled ?? false);
  const [reachBonus, setReachBonus] = useState(
    String(benefits.signup_bonus_on_reach?.points ?? ''),
  );
  const [birthday, setBirthday] = useState(
    benefits.birthday_gift?.enabled ? String(benefits.birthday_gift.points) : '',
  );
  const [earlyAccess, setEarlyAccess] = useState(
    benefits.early_access?.enabled ? String(benefits.early_access.hours_before) : '',
  );
  const [earlyCollections, setEarlyCollections] = useState<string[]>(
    benefits.early_access?.collection_ids ?? [],
  );
  const [shippingMin, setShippingMin] = useState(
    benefits.free_shipping?.min_order_amount?.[currency] ?? '',
  );
  const [icon, setIcon] = useState<string | null>(tier?.icon_asset_id ?? null);
  const [perks, setPerks] = useState(
    (benefits.custom_perks ?? []).map((perk) => perk.title).join('\n'),
  );
  const [problem, setProblem] = useState<string | null>(null);

  const int = (value: string) => Math.trunc(Number(value));
  /** Channels, methods and other currencies set through the API stay as they are. */
  const freeShippingBenefit = () => {
    const { min_order_amount: before, ...kept } = benefits.free_shipping ?? {};
    const minimums = Object.entries({ ...before, [currency]: shippingMin.trim() }).filter(
      ([, amount]) => amount !== '',
    );
    return {
      ...kept,
      enabled: true,
      ...(minimums.length === 0 ? {} : { min_order_amount: Object.fromEntries(minimums) }),
    };
  };
  const submit = async (event: SubmitEvent) => {
    event.preventDefault();
    setProblem(null);
    const perkTitles = perks
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '');
    const body = {
      name: name.trim(),
      description: description.trim() === '' ? null : description.trim(),
      threshold_value: base ? '0' : threshold.trim(),
      retention_threshold_value: retention.trim() === '' ? null : retention.trim(),
      is_invite_only: inviteOnly,
      earn_multiplier: multiplier.trim() === '' ? '1' : multiplier.trim(),
      color_hex: color.trim() === '' ? null : color.trim(),
      icon_asset_id: icon,
      benefits: {
        ...(freeShipping ? { free_shipping: freeShippingBenefit() } : {}),
        ...(reachBonus.trim() === '' ? {} : { signup_bonus_on_reach: { points: int(reachBonus) } }),
        ...(birthday.trim() === ''
          ? {}
          : {
              birthday_gift: {
                ...benefits.birthday_gift,
                enabled: true,
                points: int(birthday),
              },
            }),
        ...(earlyAccess.trim() === ''
          ? {}
          : {
              early_access: {
                enabled: true,
                hours_before: int(earlyAccess),
                ...(earlyCollections.length === 0 ? {} : { collection_ids: earlyCollections }),
              },
            }),
        ...(perkTitles.length === 0
          ? {}
          : {
              custom_perks: perkTitles.map(
                (title) => benefits.custom_perks?.find((perk) => perk.title === title) ?? { title },
              ),
            }),
      },
    };
    try {
      if (tier) {
        await callOperation(client, loyaltyTierUpdate, { id: tier.id, ...body });
      } else {
        await callOperation(client, loyaltyTierCreate, body);
      }
      show({ message: t(m.tiers.saved) });
      await queryClient.invalidateQueries();
      onClose();
    } catch (error) {
      setProblem(problemOf(error).message ?? t(m.failed));
    }
  };

  const formId = 'loyalty-tier-form';
  const number = (
    label: string,
    value: string,
    set: (value: string) => void,
    props: { min?: number; max?: number; step?: string; required?: boolean; disabled?: boolean },
  ) => (
    <label className="flex flex-col gap-1 text-sm">
      {label}
      <Input
        type="number"
        value={value}
        {...props}
        onChange={(event) => {
          set(event.target.value);
        }}
      />
    </label>
  );
  return (
    <Sheet
      open
      size="md"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={tier ? t(m.tiers.editTitle) : t(m.tiers.newTitle)}
      footer={
        <>
          <Button onClick={onClose}>{t(m.tiers.cancel)}</Button>
          <Button type="submit" form={formId} variant="primary">
            {t(m.tiers.save)}
          </Button>
        </>
      }
    >
      <form
        id={formId}
        className="flex flex-col gap-3"
        data-testid="loyalty-tier-form"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        {base ? <p className="text-muted-fg text-sm">{t(m.tiers.baseHint)}</p> : null}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.tiers.field.name)}
          <Input
            required
            maxLength={64}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
            }}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm">
          {t(m.tiers.field.description)}
          <Input
            maxLength={1000}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
            }}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          {number(t(m.tiers.field.threshold), threshold, setThreshold, {
            min: 0,
            step: 'any',
            required: true,
            disabled: base,
          })}
          {number(t(m.tiers.field.retention), retention, setRetention, {
            min: 0,
            step: 'any',
            disabled: base,
          })}
          {number(t(m.tiers.field.multiplier), multiplier, setMultiplier, {
            min: 1,
            max: 10,
            step: '0.1',
          })}
          <div className="flex flex-col gap-1 text-sm">
            <label htmlFor="tier-color">{t(m.tiers.field.color)}</label>
            <ColorPicker
              id="tier-color"
              label={t(m.tiers.field.color)}
              value={color}
              onChange={setColor}
            />
          </div>
        </div>
        <ImageField
          label={t(m.tiers.field.icon)}
          client={client}
          value={icon}
          onChange={setIcon}
          disabled={false}
        />
        {base ? null : (
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={inviteOnly}
              onCheckedChange={(checked) => {
                setInviteOnly(checked);
              }}
            />
            {t(m.tiers.field.inviteOnly)}
          </label>
        )}
        <h3 className="mt-2 text-sm font-medium">{t(m.tiers.field.benefits)}</h3>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={freeShipping}
            onCheckedChange={(checked) => {
              setFreeShipping(checked);
            }}
          />
          {t(m.tiers.field.freeShipping)}
        </label>
        {freeShipping
          ? number(t(m.tiers.field.freeShippingMin, { currency }), shippingMin, setShippingMin, {
              min: 0,
              step: 'any',
            })
          : null}
        <div className="grid grid-cols-2 gap-3">
          {number(t(m.tiers.field.reachBonus), reachBonus, setReachBonus, {
            min: 1,
            max: 1_000_000,
          })}
          {number(t(m.tiers.field.birthday), birthday, setBirthday, { min: 0, max: 100_000 })}
          {number(t(m.tiers.field.earlyAccess), earlyAccess, setEarlyAccess, {
            min: 1,
            max: 720,
          })}
        </div>
        {earlyAccess.trim() === '' ? null : (
          <SelectorPicker
            client={client}
            field="collection_ids"
            label={t(m.tiers.field.earlyCollections)}
            ids={earlyCollections}
            onChange={setEarlyCollections}
          />
        )}
        <label className="flex flex-col gap-1 text-sm">
          {t(m.tiers.field.perks)}
          <Textarea
            rows={3}
            value={perks}
            onChange={(event) => {
              setPerks(event.target.value);
            }}
          />
        </label>
        {tier ? <TranslationsLink entityType="loyalty_tier" entityId={tier.id} /> : null}
        {problem ? (
          <p role="alert" className="text-danger text-sm">
            {problem}
          </p>
        ) : null}
      </form>
    </Sheet>
  );
}
