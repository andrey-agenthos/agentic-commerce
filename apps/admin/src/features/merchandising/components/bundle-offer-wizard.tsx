import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  BUNDLE_OFFER_PLACEMENTS,
  MAX_BUNDLE_OFFER_PARTNER_GROUPS,
  merchandisingBundleOfferPartners,
  merchandisingBundleOfferPreview,
  merchandisingCreateBundleOfferFromRelations,
  productGet,
  type BundleOfferAnchor,
  type BundleOfferGroup,
  type BundleOfferReward,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { DateTimeInput, EntityPicker, type PickerOption } from '../../../shared/inputs';
import {
  Button,
  Checkbox,
  Dialog,
  Input,
  RadioGroup,
  RadioGroupItem,
  Select,
  Switch,
  useToast,
} from '../../../shared/ui';
import { categorySearch, collectionSearch, productSearch } from '../api/queries';
import { bundleOfferMessages as m } from '../lib/bundle-offer-messages';

const STEPS = ['anchor', 'partners', 'reward', 'storefront', 'review'] as const;
type Step = (typeof STEPS)[number];
type AnchorKind = BundleOfferAnchor['kind'];
const ANCHOR_KINDS: readonly AnchorKind[] = ['product', 'category', 'collection'];
type RewardKind = BundleOfferReward['kind'];
type Placement = (typeof BUNDLE_OFFER_PLACEMENTS)[number];
type Channel = { id: string; name: string; currency: string };
/** A partner group as chosen: the whole category or the checked products. */
type Choice = { whole: boolean; productIds: string[]; label: string };

function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/**
 * F11 §12.5 "Create bundle offer from relations" (F11.15): anchor, partner groups from the
 * relations with their evidence, the reward with a preview of the top combinations, storefront
 * label, placements and channels, then an F13 bundle promotion saved as a draft or activated.
 */
export function BundleOfferWizard({
  environmentId,
  product,
  channels,
  timeZone,
  canCreate,
  onCreated,
  onClose,
}: {
  environmentId: string;
  /** The product the offer starts from; null lets the person choose the anchor. */
  product: PickerOption | null;
  channels: readonly Channel[];
  /** The store's time zone, for the schedule. */
  timeZone: string;
  /** discounts:write besides merchandising:write: the operation creates an F13 promotion. */
  canCreate: boolean;
  onCreated?: ((promotionId: string) => void) | undefined;
  onClose: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const ids = useId();
  const [step, setStep] = useState<Step>('anchor');
  const [anchorKind, setAnchorKind] = useState<AnchorKind>('product');
  const [picked, setPicked] = useState<PickerOption | null>(null);
  const [anchorLabel, setAnchorLabel] = useState('');
  const [choices, setChoices] = useState<Record<string, Choice>>({});
  const [rewardKind, setRewardKind] = useState<RewardKind>('percent_all');
  const [percent, setPercent] = useState('5');
  const [price, setPrice] = useState('');
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [label, setLabel] = useState('');
  const [placements, setPlacements] = useState<Placement[]>(['pdp_bundle_offer', 'cart_fbt']);
  const [channelIds, setChannelIds] = useState<string[]>([]);
  const [combines, setCombines] = useState(false);
  const [typedName, setName] = useState<string | null>(null);
  const [startsAt, setStartsAt] = useState('');
  const [endsAt, setEndsAt] = useState('');
  const [perOrder, setPerOrder] = useState('');
  const [budgets, setBudgets] = useState<Record<string, string>>({});
  const [problem, setProblem] = useState<string | null>(null);

  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: `client` is the service object; the environment id in the key identifies it
  const detail = useQuery({
    queryKey: [productGet.name, environmentId, product?.id],
    enabled: product !== null,
    queryFn: ({ signal }) =>
      callOperation(client, productGet, { id: product?.id ?? '' }, { signal }),
  });
  const categoryId = detail.data?.primary_category ?? null;
  // The starting product answers for itself and for its category; everything else is picked.
  const picks = product === null || anchorKind === 'collection';
  const anchorId = picks
    ? (picked?.id ?? null)
    : anchorKind === 'category'
      ? categoryId
      : product.id;
  const anchor = ((): BundleOfferAnchor | null => {
    if (anchorId === null) return null;
    if (anchorKind === 'category') return { kind: 'category', category_id: anchorId };
    if (anchorKind === 'collection') return { kind: 'collection', collection_id: anchorId };
    return { kind: 'product', product_id: anchorId };
  })();
  const name = typedName ?? (picks ? picked?.label : product.label) ?? '';
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: as above
  const partners = useQuery({
    queryKey: [merchandisingBundleOfferPartners.name, environmentId, anchor],
    enabled: anchor !== null,
    queryFn: ({ signal }) =>
      callOperation(
        client,
        merchandisingBundleOfferPartners,
        // `enabled` guarantees an anchor.
        { anchor: anchor as BundleOfferAnchor },
        { signal },
      ),
  });
  const groupsData = partners.data?.groups ?? [];
  const keyOf = (categoryId: string | null, index: number) => categoryId ?? `none-${String(index)}`;

  const groups = groupsData.flatMap((group, index): BundleOfferGroup[] => {
    const choice = choices[keyOf(group.category_id, index)];
    if (choice === undefined) return [];
    const labelPart = choice.label.trim() === '' ? {} : { label: choice.label.trim() };
    if (choice.whole && group.category_id !== null) {
      return [{ category_id: group.category_id, ...labelPart }];
    }
    if (choice.productIds.length === 0) return [];
    return [{ product_ids: choice.productIds, ...labelPart }];
  });
  const reward: BundleOfferReward | null = (() => {
    if (rewardKind === 'fixed_price') {
      const amount = format.parseDecimal(price);
      return amount === undefined || channelId === ''
        ? null
        : { kind: 'fixed_price', prices: [{ channel_id: channelId, amount }] };
    }
    const value = Number(format.parseDecimal(percent));
    return Number.isFinite(value) && value > 0 && value <= 100
      ? { kind: rewardKind, percent: value }
      : null;
  })();
  // eslint-disable-next-line @tanstack/query/exhaustive-deps -- FE-30: as above
  const preview = useQuery({
    queryKey: [
      merchandisingBundleOfferPreview.name,
      environmentId,
      anchor,
      groups,
      reward,
      channelId,
    ],
    enabled:
      step === 'reward' &&
      anchor !== null &&
      reward !== null &&
      groups.length > 0 &&
      channelId !== '',
    queryFn: ({ signal }) =>
      callOperation(
        client,
        merchandisingBundleOfferPreview,
        // `enabled` guarantees an anchor and a reward.
        {
          anchor: anchor as BundleOfferAnchor,
          groups,
          reward: reward as BundleOfferReward,
          channel_id: channelId,
        },
        { signal },
      ),
  });

  const chosen = Object.keys(choices).length;
  const unlabeled = groupsData.some((group, index) => {
    const choice = choices[keyOf(group.category_id, index)];
    return choice?.whole === true && choice.label.trim() === '';
  });
  const anchorNeedsLabel = anchorKind !== 'product' && anchorLabel.trim() === '';
  // A fixed price names its one channel; a percentage goes to the checked channels, or to all.
  const offerChannels = channels.filter((channel) =>
    rewardKind === 'fixed_price'
      ? channel.id === channelId
      : channelIds.length === 0 || channelIds.includes(channel.id),
  );
  const budgetAmounts = offerChannels.flatMap((channel) => {
    const typed = budgets[channel.id]?.trim() ?? '';
    return typed === '' ? [] : [[channel.id, format.parseDecimal(typed)] as const];
  });
  const datesWrong = startsAt !== '' && endsAt !== '' && startsAt >= endsAt;
  const limitsWrong =
    !/^([1-9]\d*)?$/.test(perOrder.trim()) ||
    budgetAmounts.some(([, amount]) => amount === undefined || !(Number(amount) > 0));
  const blocked: Record<Step, boolean> = {
    anchor: anchor === null || anchorNeedsLabel,
    partners: groups.length === 0 || chosen > MAX_BUNDLE_OFFER_PARTNER_GROUPS || unlabeled,
    reward: reward === null,
    storefront: false,
    review: name.trim() === '' || !canCreate || datesWrong || limitsWrong,
  };
  const at = STEPS.indexOf(step);

  const create = async (activate: boolean) => {
    if (anchor === null || reward === null) return;
    setProblem(null);
    try {
      const result = await callOperation(client, merchandisingCreateBundleOfferFromRelations, {
        name: name.trim(),
        anchor,
        ...(anchorKind === 'product' ? {} : { anchor_label: anchorLabel.trim() }),
        groups,
        reward,
        // A promotion runs only in the channels it names, so "every channel" is spelled out.
        channel_ids: offerChannels.map((channel) => channel.id),
        combines_with_catalogue: combines,
        ...(label.trim() === '' ? {} : { storefront_label: label.trim() }),
        placements,
        ...(startsAt === '' ? {} : { starts_at: startsAt }),
        ...(endsAt === '' ? {} : { ends_at: endsAt }),
        ...(perOrder.trim() === '' ? {} : { max_applications_per_order: Number(perOrder) }),
        ...(budgetAmounts.length === 0
          ? {}
          : {
              budget_amounts: Object.fromEntries(
                budgetAmounts.flatMap(([id, amount]) =>
                  amount === undefined ? [] : [[id, amount]],
                ),
              ),
            }),
        activate,
      });
      await queryClient.invalidateQueries();
      show({ message: t(m.created, { name: result.promotion.name }) });
      onClose();
      onCreated?.(result.promotion.id);
    } catch (error) {
      setProblem(messageOf(error) ?? t(m.failed));
    }
  };

  // The partners belong to the anchor, so another anchor starts them over.
  const changeAnchor = (kind: AnchorKind, option: PickerOption | null) => {
    setAnchorKind(kind);
    setPicked(option);
    setAnchorLabel(option?.label ?? '');
    setChoices({});
  };
  const anchorPicker = {
    product: { label: m.anchorPick.product, search: productSearch(api, environmentId) },
    category: { label: m.anchorPick.category, search: categorySearch(api, environmentId) },
    collection: { label: m.anchorPick.collection, search: collectionSearch(api, environmentId) },
  }[anchorKind];
  const anchorOption = (kind: AnchorKind): string => {
    if (product === null || kind === 'collection') return t(m.anchorAny[kind]);
    return kind === 'product' ? t(m.anchorProduct, { name: product.label }) : t(m.anchorCategory);
  };
  const toggleGroup = (key: string, on: boolean, fallbackLabel: string) => {
    setChoices(
      on
        ? { ...choices, [key]: { whole: false, productIds: [], label: fallbackLabel } }
        : Object.fromEntries(Object.entries(choices).filter(([entry]) => entry !== key)),
    );
  };
  const updateGroup = (key: string, change: Partial<Choice>) => {
    const current = choices[key];
    if (current === undefined) return;
    setChoices({ ...choices, [key]: { ...current, ...change } });
  };
  const money = (value: { amount: string; currency: string } | null) =>
    value === null ? '—' : format.money(value.amount, value.currency);

  return (
    <Dialog
      open
      variant="large"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.title)}
      description={t(m.stepOf, { step: at + 1, count: STEPS.length, name: t(m.step[step]) })}
      footerStart={
        at === 0 ? undefined : (
          <Button
            onClick={() => {
              setStep(STEPS[at - 1] ?? 'anchor');
            }}
          >
            {t(m.back)}
          </Button>
        )
      }
      footer={
        step === 'review' ? (
          <>
            <Button
              disabled={blocked.review}
              onClick={() => {
                void create(false);
              }}
            >
              {t(m.saveDraft)}
            </Button>
            <Button
              variant="primary"
              disabled={blocked.review}
              onClick={() => {
                void create(true);
              }}
            >
              {t(m.activate)}
            </Button>
          </>
        ) : (
          <Button
            variant="primary"
            disabled={blocked[step]}
            onClick={() => {
              setStep(STEPS[at + 1] ?? 'review');
            }}
          >
            {t(m.next)}
          </Button>
        )
      }
    >
      <div className="flex flex-col gap-4 text-sm">
        {step === 'anchor' ? (
          <>
            <RadioGroup
              value={anchorKind}
              onValueChange={(value) => {
                changeAnchor(value as AnchorKind, null);
              }}
            >
              {ANCHOR_KINDS.map((kind) => (
                <label key={kind} className="flex items-center gap-2">
                  <RadioGroupItem
                    value={kind}
                    disabled={kind === 'category' && product !== null && categoryId === null}
                  />
                  {anchorOption(kind)}
                </label>
              ))}
            </RadioGroup>
            {detail.isSuccess && categoryId === null ? (
              <p className="text-muted-fg text-xs">{t(m.anchorNoCategory)}</p>
            ) : null}
            {picks ? (
              <div className="max-w-sm">
                <EntityPicker
                  key={anchorKind}
                  label={t(anchorPicker.label)}
                  value={picked === null ? [] : [picked]}
                  queryKey={['merch-bundle-offer-anchor', environmentId, anchorKind]}
                  search={anchorPicker.search}
                  onChange={(next) => {
                    changeAnchor(anchorKind, next.at(-1) ?? null);
                  }}
                />
              </div>
            ) : null}
            {anchorKind === 'product' ? null : (
              <label className="flex max-w-sm flex-col gap-1">
                {t(m.anchorLabel)}
                <Input
                  value={anchorLabel}
                  onChange={(event) => {
                    setAnchorLabel(event.target.value);
                  }}
                />
              </label>
            )}
            {partners.data === undefined ? null : (
              <p className="text-muted-fg">
                {t(m.matchCount, { count: partners.data.anchor_product_count })}
              </p>
            )}
          </>
        ) : null}

        {step === 'partners' ? (
          partners.isPending ? (
            <p className="text-muted-fg">{t(m.partnersLoading)}</p>
          ) : groupsData.length === 0 ? (
            <p className="text-muted-fg">{t(m.partnersEmpty)}</p>
          ) : (
            <>
              <p className="text-muted-fg">
                {t(m.partnersHint, { max: MAX_BUNDLE_OFFER_PARTNER_GROUPS })}
              </p>
              {groupsData.map((group, index) => {
                const key = keyOf(group.category_id, index);
                const choice = choices[key];
                const title = t(m.group, { index: index + 1 });
                return (
                  <section
                    key={key}
                    aria-label={title}
                    className="border-border flex flex-col gap-2 rounded-md border p-3"
                  >
                    <label className="flex items-center gap-2 font-medium">
                      <Checkbox
                        checked={choice !== undefined}
                        onCheckedChange={(on) => {
                          toggleGroup(key, on, group.products[0]?.name ?? '');
                        }}
                      />
                      {t(m.useGroup, { group: title, count: group.relation_count })}
                    </label>
                    {choice === undefined ? null : (
                      <>
                        <RadioGroup
                          value={choice.whole ? 'whole' : 'products'}
                          onValueChange={(value) => {
                            updateGroup(key, { whole: value === 'whole' });
                          }}
                        >
                          <label className="flex items-center gap-2">
                            <RadioGroupItem value="whole" disabled={group.category_id === null} />
                            {t(m.wholeCategory)}
                          </label>
                          <label className="flex items-center gap-2">
                            <RadioGroupItem value="products" />
                            {t(m.onlyProducts)}
                          </label>
                        </RadioGroup>
                        <label className="flex max-w-sm flex-col gap-1">
                          {t(m.groupLabel)}
                          <Input
                            value={choice.label}
                            onChange={(event) => {
                              updateGroup(key, { label: event.target.value });
                            }}
                          />
                        </label>
                      </>
                    )}
                    <ul className="flex flex-col gap-1 pl-6">
                      {group.products.map((item) => (
                        <li key={item.product_id} className="flex items-center gap-2">
                          {choice !== undefined && !choice.whole ? (
                            <Checkbox
                              aria-label={item.name}
                              checked={choice.productIds.includes(item.product_id)}
                              onCheckedChange={(on) => {
                                updateGroup(key, {
                                  productIds: on
                                    ? [...choice.productIds, item.product_id]
                                    : choice.productIds.filter((id) => id !== item.product_id),
                                });
                              }}
                            />
                          ) : null}
                          <span>{item.name}</span>
                          {item.attach_rate === null ? null : (
                            <span className="text-muted-fg text-xs">
                              {t(m.evidence, {
                                rate: format.percent(item.attach_rate),
                                lift: format.number(item.lift ?? 0),
                                orders: item.co_orders ?? 0,
                              })}
                            </span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </section>
                );
              })}
              {chosen > MAX_BUNDLE_OFFER_PARTNER_GROUPS ? (
                <p role="alert" className="text-bad-fg">
                  {t(m.tooManyGroups, { max: MAX_BUNDLE_OFFER_PARTNER_GROUPS })}
                </p>
              ) : null}
              {unlabeled ? <p className="text-muted-fg text-xs">{t(m.needsLabel)}</p> : null}
            </>
          )
        ) : null}

        {step === 'reward' ? (
          <>
            <RadioGroup
              value={rewardKind}
              onValueChange={(value) => {
                setRewardKind(value as RewardKind);
              }}
            >
              {(['percent_all', 'percent_partner', 'fixed_price'] as const).map((kind) => (
                <label key={kind} className="flex items-center gap-2">
                  <RadioGroupItem value={kind} />
                  {t(m.rewardKind[kind])}
                </label>
              ))}
            </RadioGroup>
            <div className="flex flex-wrap gap-4">
              <label className="flex flex-col gap-1">
                {t(m.channel)}
                <Select
                  value={channelId}
                  onValueChange={setChannelId}
                  options={channels.map((channel) => ({ value: channel.id, label: channel.name }))}
                />
              </label>
              {rewardKind === 'fixed_price' ? (
                <label className="flex flex-col gap-1" htmlFor={`${ids}-price`}>
                  {t(m.price)}
                  <Input
                    id={`${ids}-price`}
                    inputMode="decimal"
                    value={price}
                    onChange={(event) => {
                      setPrice(event.target.value);
                    }}
                  />
                </label>
              ) : (
                <label className="flex flex-col gap-1" htmlFor={`${ids}-percent`}>
                  {t(m.percent)}
                  <Input
                    id={`${ids}-percent`}
                    inputMode="decimal"
                    value={percent}
                    onChange={(event) => {
                      setPercent(event.target.value);
                    }}
                  />
                </label>
              )}
            </div>
            <h3 className="font-medium">{t(m.preview)}</h3>
            {preview.data === undefined ? null : preview.data.combinations.length === 0 ? (
              <p className="text-muted-fg">{t(m.previewEmpty)}</p>
            ) : (
              <table className="w-full text-left">
                <thead className="text-muted-fg text-xs">
                  <tr>
                    <th className="py-1">{t(m.columns.items)}</th>
                    <th className="py-1">{t(m.columns.itemsTotal)}</th>
                    <th className="py-1">{t(m.columns.discount)}</th>
                    <th className="py-1">{t(m.columns.total)}</th>
                  </tr>
                </thead>
                <tbody>
                  {preview.data.combinations.map((combination) => (
                    <tr
                      key={combination.items.map((item) => item.product_id).join('+')}
                      className="border-border border-t"
                    >
                      <td className="py-1">
                        {format.list(combination.items.map((item) => item.name))}
                        {combination.warnings.map((warning) => (
                          <span key={warning} className="text-bad-fg block text-xs">
                            {t(m.warning[warning])}
                          </span>
                        ))}
                      </td>
                      <td className="py-1">{money(combination.items_total)}</td>
                      <td className="py-1">{money(combination.discount)}</td>
                      <td className="py-1">{money(combination.total)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        ) : null}

        {step === 'storefront' ? (
          <>
            <label className="flex max-w-sm flex-col gap-1">
              {t(m.storefrontLabel)}
              <Input
                maxLength={60}
                value={label}
                onChange={(event) => {
                  setLabel(event.target.value);
                }}
              />
              <span className="text-muted-fg text-xs">{t(m.storefrontLabelHint)}</span>
            </label>
            <fieldset className="flex flex-col gap-1">
              <legend className="font-medium">{t(m.placements)}</legend>
              {BUNDLE_OFFER_PLACEMENTS.map((placement) => (
                <label key={placement} className="flex items-center gap-2">
                  <Checkbox
                    checked={placements.includes(placement)}
                    onCheckedChange={(on) => {
                      setPlacements(
                        on
                          ? [...placements, placement]
                          : placements.filter((entry) => entry !== placement),
                      );
                    }}
                  />
                  {t(m.placement[placement])}
                </label>
              ))}
            </fieldset>
            <fieldset className="flex flex-col gap-1">
              <legend className="font-medium">{t(m.channels)}</legend>
              <p className="text-muted-fg text-xs">{t(m.channelsHint)}</p>
              {channels.map((channel) => (
                <label key={channel.id} className="flex items-center gap-2">
                  <Checkbox
                    checked={channelIds.includes(channel.id)}
                    onCheckedChange={(on) => {
                      setChannelIds(
                        on
                          ? [...channelIds, channel.id]
                          : channelIds.filter((entry) => entry !== channel.id),
                      );
                    }}
                  />
                  {channel.name}
                </label>
              ))}
            </fieldset>
            <label className="flex items-center gap-2">
              <Switch checked={combines} onCheckedChange={setCombines} />
              {t(m.combines)}
            </label>
          </>
        ) : null}

        {step === 'review' ? (
          <>
            <label className="flex max-w-sm flex-col gap-1">
              {t(m.name)}
              <Input
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                }}
              />
            </label>
            <p>
              {t(m.summary, {
                anchor: anchorKind === 'product' ? ((product ?? picked)?.label ?? '') : anchorLabel,
                groups: groups.length,
              })}
            </p>
            <div className="grid gap-4 sm:grid-cols-2">
              <DateTimeInput
                mode="datetime"
                label={t(m.starts)}
                value={startsAt}
                onChange={setStartsAt}
                timeZone={timeZone}
              />
              <DateTimeInput
                mode="datetime"
                label={t(m.ends)}
                value={endsAt}
                onChange={setEndsAt}
                timeZone={timeZone}
              />
              <label className="flex flex-col gap-1" htmlFor={`${ids}-per-order`}>
                {t(m.perOrder)}
                <Input
                  id={`${ids}-per-order`}
                  className="num"
                  inputMode="numeric"
                  value={perOrder}
                  onChange={(event) => {
                    setPerOrder(event.target.value);
                  }}
                />
              </label>
              {offerChannels.map((channel) => (
                <label
                  key={channel.id}
                  className="flex flex-col gap-1"
                  htmlFor={`${ids}-budget-${channel.id}`}
                >
                  {t(m.budget, { channel: channel.name, currency: channel.currency })}
                  <Input
                    id={`${ids}-budget-${channel.id}`}
                    className="num"
                    inputMode="decimal"
                    value={budgets[channel.id] ?? ''}
                    onChange={(event) => {
                      setBudgets({ ...budgets, [channel.id]: event.target.value });
                    }}
                  />
                </label>
              ))}
            </div>
            <p className="text-muted-fg text-xs">{t(m.limitsHint)}</p>
            {datesWrong || limitsWrong ? (
              <p role="alert" className="text-bad-fg">
                {t(datesWrong ? m.datesWrong : m.limitsWrong)}
              </p>
            ) : null}
            {canCreate ? null : <p className="text-muted-fg">{t(m.needsDiscounts)}</p>}
          </>
        ) : null}

        {problem === null ? null : (
          <p role="alert" className="text-bad-fg">
            {problem}
          </p>
        )}
      </div>
    </Dialog>
  );
}
