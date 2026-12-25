import { ApiRequestError, callOperation } from '@commerce/api-client';
import {
  RELATION_REASON_CODE_VALUES,
  TARGET_VARIANT_STRATEGY_VALUES,
  relationRuleCreate,
  relationRuleUpdate,
  type RelationRule,
} from '@commerce/contracts';
import { useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { Controller, useForm, useWatch } from 'react-hook-form';
import { can, dashboardContextQuery } from '../../dashboard';
import { PredicateBuilder } from '../../discounts';
import { Field, UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import {
  Button,
  Checkbox,
  EmptyPanel,
  Input,
  PageHeader,
  RadioGroup,
  RadioGroupItem,
  Select,
  StatusBadge,
  Switch,
  Textarea,
  useToast,
} from '../../../shared/ui';
import { categoryOptionQuery, collectionSearch, productSearch } from '../api/queries';
import { ruleQuery } from '../api/rule-queries';
import { CategoryMap } from '../components/category-map';
import { AttributePicker } from '../components/attribute-pickers';
import { ConditionsEditor } from '../components/condition-editor';
import { SelectorCount, useSelectorCounts } from '../components/selector-counts';
import { RankingEditor } from '../components/ranking-editor';
import {
  ActivateDialog,
  DeleteDialog,
  PauseDialog,
  messageOf,
  useRuleActions,
} from '../components/rule-dialogs';
import { RulePreview } from '../components/rule-preview';
import { RULE_TONE } from '../components/rules-tab';
import { merchandisingMessages } from '../lib/messages';
import {
  RULE_RELATION_TYPES,
  draftFromRule,
  draftIssues,
  draftToBody,
  type DraftIssue,
  type RuleDraft,
  type TemplateKey,
} from '../lib/rule-form';
import { ruleMessages } from '../lib/rule-messages';
import { draftFromTemplate } from '../lib/rule-templates';

const m = ruleMessages;
const b = ruleMessages.builder;
const typeLabel = merchandisingMessages.relations.typeLabel;
const warningLabel = b.warning as Record<string, MessageDescriptor | undefined>;
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');
const newRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new');
const editRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId');

/** §12.4 builder for a new rule, started from its template; saving creates a draft and opens it. */
export function RuleCreatePage() {
  const { template = 'custom', source_category, target_category } = newRoute.useSearch();
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const source = useQuery(categoryOptionQuery(api, environmentId, source_category));
  const target = useQuery(categoryOptionQuery(api, environmentId, target_category));
  if (template === 'category_map' && (source.isLoading || target.isLoading)) return null;
  return template === 'category_map' ? (
    <CategoryMap
      {...(source.data && target.data ? { pair: [source.data, target.data] as const } : {})}
    />
  ) : (
    <RuleEditor key={template} rule={null} template={template} />
  );
}

/** §12.4 builder of a saved rule, with its lifecycle actions in the header. */
export function RuleEditPage() {
  const t = useT();
  const router = useRouter();
  const { ruleId } = editRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: rule } = useSuspenseQuery(ruleQuery(api, environmentId, ruleId));
  if (rule === null) {
    return (
      <>
        <PageHeader title={t(m.title)} />
        <div className="p-6">
          <EmptyPanel title={t(m.list.emptyTitle)} body={t(m.list.emptyBody)} />
        </div>
      </>
    );
  }
  // A new version (save, activate, pause) starts the form from the stored rule.
  return <RuleEditor key={`${rule.id}:${String(rule.version)}`} rule={rule} />;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section aria-label={title} className="border-border flex flex-col gap-3 rounded-lg border p-4">
      <h2 className="text-sm font-semibold">{title}</h2>
      {children}
    </section>
  );
}

type Pending = 'activate' | 'pause' | 'delete' | null;

function RuleEditor({
  rule,
  template = 'custom',
}: {
  rule: RelationRule | null;
  template?: TemplateKey;
}) {
  const t = useT();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const params = storeRoute.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: dashboard } = useSuspenseQuery(dashboardContextQuery(api, environmentId));
  const canWrite = can(dashboard.permissions, 'merchandising:write');
  const canDelete = can(dashboard.permissions, 'merchandising:delete');
  const readOnly = !canWrite;
  const actions = useRuleActions(client);
  const form = useForm<RuleDraft>({
    defaultValues: rule === null ? draftFromTemplate(template) : draftFromRule(rule),
  });
  const { control, register, formState, handleSubmit, getValues } = form;
  const guard = useUnsavedGuard(formState.isDirty && !formState.isSubmitting && !readOnly);
  const relationType = useWatch({ control, name: 'relation_type' });
  const variantStrategy = useWatch({ control, name: 'target_variant_strategy' });
  const counts = useSelectorCounts(client, control);
  const [issues, setIssues] = useState<DraftIssue[]>([]);
  const [problem, setProblem] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<number | undefined>(undefined);
  const [pending, setPending] = useState<Pending>(null);
  const close = () => {
    setPending(null);
  };

  const submit = handleSubmit(async (values) => {
    const found = draftIssues(values);
    setIssues(found);
    setProblem(null);
    if (found.length > 0) return;
    const body = draftToBody(values);
    try {
      if (rule === null) {
        const created = await callOperation(client, relationRuleCreate, body);
        show({ message: t(b.created) });
        await queryClient.invalidateQueries();
        await router.navigate({
          to: '/$orgSlug/$storeSlug/$envSlug/merchandising/rules/$ruleId',
          params: { ...params, ruleId: created.id },
        });
        return;
      }
      await callOperation(client, relationRuleUpdate, {
        id: rule.id,
        expected_version: rule.version,
        ...body,
      });
      show({ message: t(b.saved) });
      await queryClient.invalidateQueries();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(
        first?.field ? `${first.field}: ${first.message}` : (messageOf(error) ?? t(m.failed)),
      );
    }
  });

  const title = rule === null ? t(m.newTitle) : t(m.editTitle, { name: rule.name });

  return (
    <>
      <PageHeader
        title={title}
        actions={
          <>
            <Button asChild>
              <Link to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules" params={params}>
                {t(m.back)}
              </Link>
            </Button>
            {rule !== null && canDelete ? (
              <Button
                variant="danger-outline"
                onClick={() => {
                  setPending('delete');
                }}
              >
                {t(m.action.delete)}
              </Button>
            ) : null}
            {rule !== null && canWrite && rule.status === 'active' ? (
              <>
                <Button
                  onClick={() => {
                    setPending('pause');
                  }}
                >
                  {t(m.action.pause)}
                </Button>
                <Button
                  onClick={() => {
                    void actions.runNow(rule);
                  }}
                >
                  {t(m.action.run)}
                </Button>
              </>
            ) : null}
            {rule !== null && canWrite && rule.status !== 'active' ? (
              <Button
                disabled={formState.isDirty}
                onClick={() => {
                  setPending('activate');
                }}
              >
                {t(m.action.activate)}
              </Button>
            ) : null}
            {canWrite ? (
              <Button
                variant="primary"
                type="submit"
                form="relation-rule-form"
                disabled={formState.isSubmitting}
              >
                {t(rule === null ? b.save : b.saveChanges)}
              </Button>
            ) : null}
          </>
        }
      />
      <form
        id="relation-rule-form"
        aria-label={title}
        className="flex max-w-5xl flex-col gap-4 p-6"
        onSubmit={(event) => {
          void submit(event);
        }}
      >
        {rule === null ? null : (
          <div className="flex items-center gap-2 text-sm">
            <StatusBadge tone={RULE_TONE[rule.status]}>{t(m.status[rule.status])}</StatusBadge>
            {rule.status === 'active' ? (
              <span className="text-muted-fg text-xs">{t(b.activeNotice)}</span>
            ) : null}
          </div>
        )}
        {rule?.warnings.map((code) => {
          const message = warningLabel[code];
          return (
            <p
              key={code}
              role="alert"
              className="bg-warn-bg text-warn-fg rounded-md px-3 py-2 text-sm"
            >
              {message === undefined ? <span className="num">{code}</span> : t(message)}
            </p>
          );
        })}
        {issues.length > 0 ? (
          <div role="alert" className="bg-bad-bg text-bad-fg rounded-md px-3 py-2 text-sm">
            <p className="font-medium">{t(b.issuesTitle)}</p>
            <ul className="list-disc pl-5">
              {issues.map((issue) => {
                const text = t(issue.message, issue.params);
                return <li key={text}>{text}</li>;
              })}
            </ul>
          </div>
        ) : null}
        {problem === null ? null : (
          <p role="alert" className="text-bad-fg text-sm">
            {problem}
          </p>
        )}

        <Section title={t(b.sections.basics)}>
          <Field id="rule-name" label={t(b.name)}>
            <Input id="rule-name" disabled={readOnly} maxLength={200} {...register('name')} />
          </Field>
          <Field id="rule-description" label={t(b.description)}>
            <Textarea
              id="rule-description"
              disabled={readOnly}
              maxLength={2000}
              {...register('description')}
            />
          </Field>
          <div className="grid grid-cols-2 gap-4">
            <div className="flex flex-col gap-1 text-sm">
              <span className="font-medium">{t(b.template)}</span>
              <span className="text-muted-fg py-1.5">
                {t(m.template[getValues('template_key')])}
              </span>
            </div>
            <Field id="rule-priority" label={t(b.priority)} hint={t(b.priorityHint)}>
              <Input
                id="rule-priority"
                className="num"
                inputMode="numeric"
                disabled={readOnly}
                {...register('priority')}
              />
            </Field>
          </div>
        </Section>

        <Section title={t(b.sections.selectors)}>
          <Controller
            control={control}
            name="source_selector"
            render={({ field }) => (
              <div className="flex flex-col gap-1">
                <PredicateBuilder
                  kind="catalogue"
                  value={field.value}
                  onChange={field.onChange}
                  label={t(b.source)}
                  emptyLabel={t(b.sourceEmpty)}
                  client={client}
                  channels={dashboard.channels}
                  readOnly={readOnly}
                />
                <SelectorCount count={counts?.sources_matched} truncated={counts?.truncated} />
                <p className="text-muted-fg text-xs">{t(b.sourceHint)}</p>
              </div>
            )}
          />
          <Controller
            control={control}
            name="target_selector"
            render={({ field }) => (
              <div className="flex flex-col gap-1">
                <PredicateBuilder
                  kind="catalogue"
                  value={field.value}
                  onChange={field.onChange}
                  label={t(b.target)}
                  emptyLabel={t(b.targetEmpty)}
                  client={client}
                  channels={dashboard.channels}
                  readOnly={readOnly}
                />
                <SelectorCount count={counts?.targets_matched} truncated={counts?.truncated} />
                <p className="text-muted-fg text-xs">{t(b.targetHint)}</p>
              </div>
            )}
          />
        </Section>

        <Section title={t(b.sections.conditions)}>
          <ConditionsEditor
            control={control}
            register={register}
            readOnly={readOnly}
            collectionSearch={collectionSearch(api, environmentId)}
            client={client}
          />
        </Section>

        <Section title={t(b.sections.ranking)}>
          <RankingEditor control={control} register={register} readOnly={readOnly} />
        </Section>

        <Section title={t(b.sections.output)}>
          <div className="grid grid-cols-2 gap-4">
            <Field id="rule-relation-type" label={t(b.relationType)}>
              <Controller
                control={control}
                name="relation_type"
                render={({ field }) => (
                  <Select
                    id="rule-relation-type"
                    value={field.value}
                    disabled={readOnly}
                    onValueChange={field.onChange}
                    options={RULE_RELATION_TYPES.map((value) => ({
                      value,
                      label: t(typeLabel[value]),
                    }))}
                  />
                )}
              />
            </Field>
            <Field id="rule-reason" label={t(b.reasonCode)}>
              <Controller
                control={control}
                name="reason_code"
                render={({ field }) => (
                  <Select
                    id="rule-reason"
                    value={field.value}
                    disabled={readOnly}
                    onValueChange={field.onChange}
                    options={[
                      { value: '', label: t(b.noReason) },
                      ...RELATION_REASON_CODE_VALUES.map((value) => ({
                        value,
                        label: t(b.reason[value]),
                      })),
                    ]}
                  />
                )}
              />
            </Field>
            <Field id="rule-max-source" label={t(b.maxPerSource)}>
              <Input
                id="rule-max-source"
                className="num"
                inputMode="numeric"
                disabled={readOnly}
                {...register('max_targets_per_source')}
              />
            </Field>
            <Field
              id="rule-max-category"
              label={t(b.maxPerCategory)}
              hint={t(b.maxPerCategoryHint)}
            >
              <Input
                id="rule-max-category"
                className="num"
                inputMode="numeric"
                disabled={readOnly}
                {...register('max_targets_per_category')}
              />
            </Field>
            <Field id="rule-variant-strategy" label={t(b.variantStrategy)}>
              <Controller
                control={control}
                name="target_variant_strategy"
                render={({ field }) => (
                  <Select
                    id="rule-variant-strategy"
                    value={field.value}
                    disabled={readOnly}
                    onValueChange={field.onChange}
                    options={TARGET_VARIANT_STRATEGY_VALUES.map((value) => ({
                      value,
                      label: t(b.variantStrategyLabel[value]),
                    }))}
                  />
                )}
              />
            </Field>
            {variantStrategy === 'matching_attributes' ? (
              <Field
                id="rule-variant-attributes"
                label={t(b.variantAttributes)}
                hint={t(b.variantAttributesHint)}
              >
                <Controller
                  control={control}
                  name="variant_match_attributes"
                  render={({ field }) => (
                    <AttributePicker
                      client={client}
                      id="rule-variant-attributes"
                      label={t(b.variantAttributes)}
                      multiple
                      value={field.value}
                      disabled={readOnly}
                      onChange={field.onChange}
                    />
                  )}
                />
              </Field>
            ) : (
              <div />
            )}
          </div>
          <label className="flex items-center gap-2 text-sm">
            <Controller
              control={control}
              name="apply_per_source_variant"
              render={({ field }) => (
                <Switch
                  aria-label={t(b.perVariant)}
                  checked={field.value}
                  disabled={readOnly}
                  onCheckedChange={field.onChange}
                />
              )}
            />
            {t(b.perVariant)}
          </label>
          <div className="flex flex-col gap-1">
            <label className="flex items-center gap-2 text-sm">
              <Controller
                control={control}
                name="bidirectional"
                render={({ field }) => (
                  <Switch
                    aria-label={t(b.bidirectional)}
                    checked={relationType === 'alternative' ? true : field.value}
                    disabled={readOnly || relationType === 'alternative'}
                    onCheckedChange={field.onChange}
                  />
                )}
              />
              {t(b.bidirectional)}
            </label>
            {relationType === 'alternative' ? (
              <p className="text-muted-fg text-xs">{t(b.alternativeBidirectional)}</p>
            ) : null}
          </div>
          <Field id="rule-output" label={t(b.outputStatus)}>
            <Controller
              control={control}
              name="output_status"
              render={({ field }) => (
                <RadioGroup
                  id="rule-output"
                  className="flex gap-4"
                  value={field.value}
                  disabled={readOnly}
                  onValueChange={field.onChange}
                >
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="active" />
                    {t(b.outputActive)}
                  </label>
                  <label className="flex items-center gap-2 text-sm">
                    <RadioGroupItem value="suggested" />
                    {t(b.outputSuggested)}
                  </label>
                </RadioGroup>
              )}
            />
          </Field>
          {dashboard.channels.length === 0 ? null : (
            <Controller
              control={control}
              name="channel_ids"
              render={({ field }) => (
                <div role="group" aria-label={t(b.channels)} className="flex flex-col gap-1">
                  <span className="text-sm font-medium">{t(b.channels)}</span>
                  <div className="flex flex-wrap gap-4">
                    {dashboard.channels.map((channel) => (
                      <label key={channel.id} className="flex items-center gap-2 text-sm">
                        <Checkbox
                          checked={field.value.includes(channel.id)}
                          disabled={readOnly}
                          onCheckedChange={(checked) => {
                            field.onChange(
                              checked
                                ? [...field.value, channel.id]
                                : field.value.filter((id) => id !== channel.id),
                            );
                          }}
                        />
                        {channel.name}
                      </label>
                    ))}
                  </div>
                  <p className="text-muted-fg text-xs">{t(b.channelsHint)}</p>
                </div>
              )}
            />
          )}
        </Section>

        <Section title={t(b.sections.preview)}>
          <RulePreview
            client={client}
            getDraft={getValues}
            productSearch={productSearch(api, environmentId)}
            onResult={(result) => {
              setEstimate(result.estimated_edges);
            }}
          />
        </Section>
      </form>
      <UnsavedChangesDialog guard={guard} />
      {rule !== null && pending === 'activate' ? (
        <ActivateDialog
          rule={rule}
          estimatedEdges={estimate}
          onClose={close}
          onConfirm={() => {
            void actions.activate(rule);
          }}
        />
      ) : null}
      {rule !== null && pending === 'pause' ? (
        <PauseDialog
          rule={rule}
          onClose={close}
          onConfirm={(removeEdges) => {
            close();
            void actions.pause(rule, removeEdges);
          }}
        />
      ) : null}
      {rule !== null && pending === 'delete' ? (
        <DeleteDialog
          rule={rule}
          onClose={close}
          onConfirm={(keepEdges) => {
            close();
            void actions.remove(rule, keepEdges).then((deleted) => {
              if (deleted) {
                void router.navigate({
                  to: '/$orgSlug/$storeSlug/$envSlug/merchandising/rules',
                  params,
                });
              }
            });
          }}
        />
      ) : null}
    </>
  );
}
