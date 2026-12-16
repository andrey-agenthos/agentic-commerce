import { useId, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { EntityPicker } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
} from '../../../shared/ui';
import { entitySearch, type Client } from '../api/search';
import {
  effectiveValueType,
  emptyChannel,
  newGroup,
  rewardTypesOf,
  usesCataloguePredicate,
  usesGroups,
  usesOrderPredicate,
  type BundleMode,
  type ChannelDraft,
  type GroupDraft,
  type GroupRole,
  type PromotionType,
  type RewardType,
  type RewardValueType,
  type RuleDraft,
} from '../lib/builder';
import { builderMessages as m } from '../lib/builder-messages';
import { MAX_GROUPS, MAX_TIERS } from '../lib/limits';
import { PredicateBuilder, type ChannelRef } from './predicate-builder';

type Props = {
  type: PromotionType;
  rule: RuleDraft;
  index: number;
  onChange: (rule: RuleDraft) => void;
  onRemove?: (() => void) | undefined;
  /** The promotion's selected channels: one value row each. */
  channels: readonly ChannelRef[];
  client: Client;
  readOnly: boolean;
};

const VALUE_TYPES: Record<PromotionType, readonly RewardValueType[]> = {
  catalogue: ['percentage', 'fixed', 'fixed_price'],
  buy_x_get_y: ['percentage', 'fixed', 'fixed_price'],
  bundle: ['percentage'],
  order: ['percentage', 'fixed'],
  shipping: ['percentage', 'fixed', 'fixed_price'],
  tiered: ['percentage', 'fixed'],
};

function Field({
  label,
  htmlFor,
  children,
  hint,
}: {
  label: string;
  htmlFor?: string;
  hint?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={htmlFor} className="text-sm font-medium">
        {label}
      </label>
      {children}
      {hint ? <p className="text-muted-fg text-xs">{hint}</p> : null}
    </div>
  );
}

/** One rule card of the builder (F13 §12.2 sections B and C), shaped by the promotion type. */
export function RuleEditor({
  type,
  rule,
  index,
  onChange,
  onRemove,
  channels,
  client,
  readOnly,
}: Props) {
  const t = useT();
  const id = useId();
  const set = (patch: Partial<RuleDraft>) => {
    onChange({ ...rule, ...patch });
  };
  const setChannel = (channelId: string, patch: Partial<ChannelDraft>) => {
    set({
      channels: {
        ...rule.channels,
        [channelId]: { ...(rule.channels[channelId] ?? emptyChannel()), ...patch },
      },
    });
  };
  const valueOf = (channelId: string) => rule.channels[channelId] ?? emptyChannel();
  const valueType = effectiveValueType(type, rule);
  const rewardTypes = rewardTypesOf(type, rule.tier_basis);
  const number = String(index + 1);
  const bundleFixed = type === 'bundle' && rule.bundle_reward_mode !== 'per_item';

  const catalogueLabel =
    type === 'catalogue' || (type === 'tiered' && rule.tier_basis === 'quantity')
      ? t(m.rule.products)
      : t(m.rule.eligibleItems);

  return (
    <section
      aria-label={t(m.rule.title, { number })}
      className="border-border bg-panel flex flex-col gap-4 rounded-md border p-4"
    >
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-semibold">{t(m.rule.title, { number })}</h3>
        {onRemove && !readOnly ? (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={onRemove}>
            {t(m.rule.remove)}
          </Button>
        ) : null}
      </div>
      <Field label={t(m.rule.name)} htmlFor={`${id}-name`}>
        <Input
          id={`${id}-name`}
          disabled={readOnly}
          value={rule.name}
          onChange={(event) => {
            set({ name: event.target.value });
          }}
        />
      </Field>

      {type === 'tiered' ? (
        <Field label={t(m.rule.tierBasis)} htmlFor={`${id}-basis`}>
          <Select
            id={`${id}-basis`}
            disabled={readOnly}
            value={rule.tier_basis}
            onValueChange={(next) => {
              const basis = next === 'quantity' ? 'quantity' : 'subtotal';
              set({ tier_basis: basis, reward_type: rewardTypesOf(type, basis)[0] });
            }}
            options={(['subtotal', 'quantity'] as const).map((basis) => ({
              value: basis,
              label: t(m.rule.tierBases[basis]),
            }))}
          />
        </Field>
      ) : null}

      {usesCataloguePredicate(type, rule) ? (
        <PredicateBuilder
          kind="catalogue"
          label={catalogueLabel}
          emptyLabel={t(m.predicate.allProducts)}
          value={rule.catalogue_predicate}
          onChange={(next) => {
            set({ catalogue_predicate: next });
          }}
          client={client}
          channels={channels}
          readOnly={readOnly}
        />
      ) : null}
      {usesOrderPredicate(type, rule) ? (
        <PredicateBuilder
          kind="order"
          label={t(m.rule.cartConditions)}
          emptyLabel={t(m.rule.cartConditionsHint)}
          value={rule.order_predicate}
          onChange={(next) => {
            set({ order_predicate: next });
          }}
          client={client}
          channels={channels}
          readOnly={readOnly}
        />
      ) : null}

      {usesGroups(type) ? (
        <GroupsEditor
          type={type}
          rule={rule}
          groups={rule.groups}
          onChange={(groups) => {
            set({ groups });
          }}
          channels={channels}
          client={client}
          readOnly={readOnly}
        />
      ) : null}

      {type === 'buy_x_get_y' ? (
        <div className="flex flex-col gap-2">
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={rule.repeat}
              disabled={readOnly}
              onCheckedChange={(checked) => {
                set({ repeat: checked });
              }}
            />
            {t(m.rule.repeat)}
          </label>
          <label className="flex items-center gap-2 text-sm">
            <Checkbox
              checked={rule.reward_unit_selection === 'cheapest_first'}
              disabled={readOnly}
              onCheckedChange={(checked) => {
                set({ reward_unit_selection: checked ? 'cheapest_first' : 'most_expensive_first' });
              }}
            />
            {t(m.rule.cheapestFirst)}
          </label>
        </div>
      ) : null}

      {rewardTypes.length > 1 ? (
        <Field label={t(m.rule.rewardType)} htmlFor={`${id}-reward`}>
          <Select
            id={`${id}-reward`}
            disabled={readOnly}
            value={rule.reward_type}
            onValueChange={(next) => {
              set({ reward_type: next as RewardType });
            }}
            options={rewardTypes.map((reward) => ({
              value: reward,
              label: t(m.rule.rewardTypes[reward]),
            }))}
          />
        </Field>
      ) : null}

      {type === 'bundle' ? (
        <Field label={t(m.rule.bundleMode)}>
          <RadioGroup
            value={rule.bundle_reward_mode}
            disabled={readOnly}
            aria-label={t(m.rule.bundleMode)}
            onValueChange={(next) => {
              set({ bundle_reward_mode: next as BundleMode });
            }}
          >
            {(['per_item', 'fixed_off_instance', 'fixed_instance_price'] as const).map((mode) => (
              <label key={mode} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={mode} />
                {t(m.rule.bundleModes[mode])}
              </label>
            ))}
          </RadioGroup>
        </Field>
      ) : null}

      {type === 'tiered' && rule.tier_basis === 'quantity' ? (
        <Field label={t(m.rule.tierMode)}>
          <RadioGroup
            value={rule.tier_mode}
            disabled={readOnly}
            aria-label={t(m.rule.tierMode)}
            onValueChange={(next) => {
              set({ tier_mode: next === 'incremental' ? 'incremental' : 'all_units' });
            }}
          >
            {(['all_units', 'incremental'] as const).map((mode) => (
              <label key={mode} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={mode} />
                {t(m.rule.tierModes[mode])}
              </label>
            ))}
          </RadioGroup>
        </Field>
      ) : null}

      {rule.reward_type === 'gift' ? (
        <div className="flex flex-col gap-3">
          <EntityPicker
            label={t(m.rule.gifts)}
            multiple
            disabled={readOnly}
            value={rule.gift_variants}
            queryKey={['promotion-gift-variants']}
            search={entitySearch(client, 'variant')}
            onChange={(next) => {
              set({
                gift_variants: next.map((option) => ({ id: option.id, label: option.label })),
              });
            }}
          />
          <Field label={t(m.rule.giftQuantity)} htmlFor={`${id}-gift-qty`}>
            <Input
              id={`${id}-gift-qty`}
              className="num w-24"
              inputMode="numeric"
              disabled={readOnly}
              value={String(rule.gift_quantity)}
              onChange={(event) => {
                set({
                  gift_quantity: Math.min(
                    10,
                    Math.max(1, Number.parseInt(event.target.value, 10) || 1),
                  ),
                });
              }}
            />
          </Field>
          <label className="flex items-center gap-2 text-sm">
            <Switch
              checked={rule.gift_selection === 'customer_choice'}
              disabled={readOnly}
              onCheckedChange={(checked) => {
                set({ gift_selection: checked ? 'customer_choice' : 'first_available' });
              }}
            />
            {t(m.rule.giftChoice)}
          </label>
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {type !== 'bundle' ? (
            <Field label={t(m.rule.valueType)} htmlFor={`${id}-value-type`}>
              <Select
                id={`${id}-value-type`}
                disabled={readOnly}
                value={rule.reward_value_type}
                onValueChange={(next) => {
                  set({ reward_value_type: next as RewardValueType });
                }}
                options={VALUE_TYPES[type].map((kind) => ({
                  value: kind,
                  label: t(m.rule.valueTypes[kind]),
                }))}
              />
            </Field>
          ) : null}
          {valueType === 'percentage' && type !== 'tiered' && !bundleFixed ? (
            <label className="flex items-center gap-2 text-sm">
              <Switch
                checked={rule.same_value}
                disabled={readOnly}
                onCheckedChange={(checked) => {
                  set({ same_value: checked });
                }}
              />
              {t(m.rule.samePercent)}
            </label>
          ) : null}
          {valueType === 'percentage' && rule.same_value && type !== 'tiered' && !bundleFixed ? (
            <Field label={t(m.rule.percent)} htmlFor={`${id}-percent`}>
              <Input
                id={`${id}-percent`}
                className="num w-28"
                inputMode="decimal"
                disabled={readOnly}
                value={rule.reward_value}
                onChange={(event) => {
                  set({ reward_value: event.target.value.replace(',', '.') });
                }}
              />
            </Field>
          ) : null}
          <ChannelValues
            type={type}
            rule={rule}
            channels={channels}
            valueOf={valueOf}
            setChannel={setChannel}
            readOnly={readOnly}
          />
        </div>
      )}

      {rule.reward_type === 'shipping_discount' ? (
        <Field
          label={t(m.rule.countries)}
          htmlFor={`${id}-countries`}
          hint={t(m.rule.countriesHint)}
        >
          <Input
            id={`${id}-countries`}
            className="num"
            disabled={readOnly}
            value={rule.shipping_country_codes}
            onChange={(event) => {
              set({ shipping_country_codes: event.target.value });
            }}
          />
        </Field>
      ) : null}
    </section>
  );
}

function ChannelValues({
  type,
  rule,
  channels,
  valueOf,
  setChannel,
  readOnly,
}: {
  type: PromotionType;
  rule: RuleDraft;
  channels: readonly ChannelRef[];
  valueOf: (channelId: string) => ChannelDraft;
  setChannel: (channelId: string, patch: Partial<ChannelDraft>) => void;
  readOnly: boolean;
}) {
  const t = useT();
  const valueType = effectiveValueType(type, rule);
  const bundleFixed = type === 'bundle' && rule.bundle_reward_mode !== 'per_item';
  const perChannelValue =
    !bundleFixed && type !== 'tiered' && !(valueType === 'percentage' && rule.same_value);
  const maxCap = valueType === 'percentage' && type !== 'tiered' && !bundleFixed;
  if (channels.length === 0) return <p className="text-muted-fg text-sm">{t(m.rule.noChannels)}</p>;
  if (!perChannelValue && !maxCap && !bundleFixed && type !== 'tiered') return null;
  const decimal = (text: string) => text.replace(',', '.');

  return (
    <div className="flex flex-col gap-3">
      <h4 className="text-sm font-medium">{t(m.rule.valuesTitle)}</h4>
      {channels.map((channel) => {
        const values = valueOf(channel.id);
        const params = { channel: channel.name, currency: channel.currency };
        if (type === 'tiered') {
          return (
            <TiersTable
              key={channel.id}
              label={t(m.rule.tiersIn, params)}
              tiers={values.tiers}
              readOnly={readOnly}
              onChange={(tiers) => {
                setChannel(channel.id, { tiers });
              }}
            />
          );
        }
        return (
          <div key={channel.id} className="grid grid-cols-2 gap-3">
            {bundleFixed ? (
              <Field label={t(m.rule.bundlePrice, params)} htmlFor={`bundle-${channel.id}`}>
                <Input
                  id={`bundle-${channel.id}`}
                  className="num"
                  inputMode="decimal"
                  disabled={readOnly}
                  value={values.bundle_price_amount}
                  onChange={(event) => {
                    setChannel(channel.id, { bundle_price_amount: decimal(event.target.value) });
                  }}
                />
              </Field>
            ) : null}
            {perChannelValue ? (
              <Field
                label={t(m.rule.channelValue, {
                  ...params,
                  currency: valueType === 'percentage' ? '%' : channel.currency,
                })}
                htmlFor={`value-${channel.id}`}
              >
                <Input
                  id={`value-${channel.id}`}
                  className="num"
                  inputMode="decimal"
                  disabled={readOnly}
                  value={values.reward_value}
                  onChange={(event) => {
                    setChannel(channel.id, { reward_value: decimal(event.target.value) });
                  }}
                />
              </Field>
            ) : null}
            {maxCap ? (
              <Field label={t(m.rule.maxDiscount, params)} htmlFor={`cap-${channel.id}`}>
                <Input
                  id={`cap-${channel.id}`}
                  className="num"
                  inputMode="decimal"
                  disabled={readOnly}
                  value={values.max_discount_amount}
                  onChange={(event) => {
                    setChannel(channel.id, { max_discount_amount: decimal(event.target.value) });
                  }}
                />
              </Field>
            ) : null}
          </div>
        );
      })}
    </div>
  );
}

function TiersTable({
  label,
  tiers,
  onChange,
  readOnly,
}: {
  label: string;
  tiers: RuleDraft['channels'][string]['tiers'];
  onChange: (tiers: RuleDraft['channels'][string]['tiers']) => void;
  readOnly: boolean;
}) {
  const t = useT();
  const update = (index: number, patch: Partial<{ threshold: string; value: string }>) => {
    onChange(tiers.map((tier, i) => (i === index ? { ...tier, ...patch } : tier)));
  };
  return (
    <div role="group" aria-label={label} className="flex flex-col gap-2">
      <p className="text-sm">{label}</p>
      {tiers.map((tier, index) => {
        const number = String(index + 1);
        return (
          // eslint-disable-next-line react/no-array-index-key -- FE-21: tiers have no id; their order is their identity
          <div key={index} className="flex items-center gap-2">
            <Input
              className="num w-28"
              inputMode="decimal"
              aria-label={`${t(m.rule.threshold)} ${number}`}
              disabled={readOnly}
              value={tier.threshold}
              onChange={(event) => {
                update(index, { threshold: event.target.value.replace(',', '.') });
              }}
            />
            <Input
              className="num w-28"
              inputMode="decimal"
              aria-label={`${t(m.rule.tierValue)} ${number}`}
              disabled={readOnly}
              value={tier.value}
              onChange={(event) => {
                update(index, { value: event.target.value.replace(',', '.') });
              }}
            />
            {readOnly ? null : (
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  onChange(tiers.filter((_, i) => i !== index));
                }}
              >
                {t(m.rule.removeTier, { number })}
              </Button>
            )}
          </div>
        );
      })}
      {readOnly || tiers.length >= MAX_TIERS ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              onChange([...tiers, { threshold: '', value: '' }]);
            }}
          >
            {t(m.rule.addTier)}
          </Button>
        </div>
      )}
    </div>
  );
}

function GroupsEditor({
  type,
  rule,
  groups,
  onChange,
  channels,
  client,
  readOnly,
}: {
  type: PromotionType;
  rule: RuleDraft;
  groups: GroupDraft[];
  onChange: (groups: GroupDraft[]) => void;
  channels: readonly ChannelRef[];
  client: Client;
  readOnly: boolean;
}) {
  const t = useT();
  const update = (index: number, patch: Partial<GroupDraft>) => {
    onChange(groups.map((group, i) => (i === index ? { ...group, ...patch } : group)));
  };
  const roles: readonly GroupRole[] =
    type === 'buy_x_get_y' ? ['qualifier', 'reward'] : ['both', 'qualifier', 'reward'];
  return (
    <div className="flex flex-col gap-3">
      <h4 className="text-sm font-medium">{t(m.rule.groups)}</h4>
      {groups.map((group, index) => {
        const number = String(index + 1);
        return (
          <div
            key={group.id ?? `new-${String(index)}`}
            role="group"
            aria-label={t(m.rule.group, { number })}
            className="border-border flex flex-col gap-3 rounded-md border p-3"
          >
            <div className="grid grid-cols-3 gap-3">
              <Field label={t(m.rule.groupLabel)} htmlFor={`group-${number}-label`}>
                <Input
                  id={`group-${number}-label`}
                  disabled={readOnly}
                  value={group.label}
                  onChange={(event) => {
                    update(index, { label: event.target.value });
                  }}
                />
              </Field>
              <Field label={t(m.rule.groupRole)} htmlFor={`group-${number}-role`}>
                <Select
                  id={`group-${number}-role`}
                  disabled={readOnly}
                  value={group.role}
                  onValueChange={(next) => {
                    update(index, { role: next as GroupRole });
                  }}
                  options={roles.map((role) => ({
                    value: role,
                    label: t(m.rule.groupRoles[role]),
                  }))}
                />
              </Field>
              <Field label={t(m.rule.groupQuantity)} htmlFor={`group-${number}-qty`}>
                <Input
                  id={`group-${number}-qty`}
                  className="num"
                  inputMode="numeric"
                  disabled={readOnly}
                  value={String(group.quantity)}
                  onChange={(event) => {
                    update(index, {
                      quantity: Math.min(
                        100,
                        Math.max(1, Number.parseInt(event.target.value, 10) || 1),
                      ),
                    });
                  }}
                />
              </Field>
            </div>
            {type === 'bundle' && rule.bundle_reward_mode === 'per_item' ? (
              <Field label={t(m.rule.groupOverride)} htmlFor={`group-${number}-override`}>
                <Input
                  id={`group-${number}-override`}
                  className="num w-28"
                  inputMode="decimal"
                  disabled={readOnly}
                  value={group.reward_value_override}
                  onChange={(event) => {
                    update(index, { reward_value_override: event.target.value.replace(',', '.') });
                  }}
                />
              </Field>
            ) : null}
            <PredicateBuilder
              kind="catalogue"
              label={t(m.rule.groupItems)}
              emptyLabel={t(m.predicate.allProducts)}
              value={group.selector}
              onChange={(selector) => {
                update(index, { selector });
              }}
              client={client}
              channels={channels}
              readOnly={readOnly}
            />
            {readOnly ? null : (
              <div>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => {
                    onChange(groups.filter((_, i) => i !== index));
                  }}
                >
                  {t(m.rule.removeGroup, { number })}
                </Button>
              </div>
            )}
          </div>
        );
      })}
      {readOnly || groups.length >= MAX_GROUPS ? null : (
        <div>
          <Button
            size="sm"
            onClick={() => {
              onChange([...groups, newGroup(type === 'buy_x_get_y' ? 'reward' : 'both', '')]);
            }}
          >
            {t(m.rule.addGroup)}
          </Button>
        </div>
      )}
    </div>
  );
}
