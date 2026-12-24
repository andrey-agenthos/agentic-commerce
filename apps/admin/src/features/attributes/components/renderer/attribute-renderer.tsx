import type { Attribute } from '@commerce/contracts';
import { AlertTriangle, Info, Lock } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Card } from '../../../../shared/form';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, StatusBadge, Tooltip, cn } from '../../../../shared/ui';
import { useCollapsedGroups } from '../../hooks/use-collapsed-groups';
import { INPUT_TYPE_ICONS } from '../../lib/renderer/icons';
import { rendererMessages as m } from '../../lib/renderer/messages';
import { validateDraft, type Problem } from '../../lib/renderer/validate';
import {
  displayDraft,
  emptyDraft,
  isEmptyDraft,
  satisfiesRequired,
  type AttributeDraft,
  type RendererAssignment,
} from '../../lib/renderer/value';
import { AttributeEditor, type EditorContext } from './editors';

/** The group fields the renderer orders and collapses by. */
export type RendererGroup = { id: string; sort_order: number; is_collapsed_by_default: boolean };

export type AttributeRendererProps = {
  context: EditorContext;
  /** The assignments of the owner's type, in any order. */
  assignments: readonly RendererAssignment[];
  groups: readonly RendererGroup[];
  /** Drafts by attribute id; a missing one is empty. */
  values: Readonly<Record<string, AttributeDraft>>;
  onChange?: (attributeId: string, draft: AttributeDraft) => void;
  /** Formatted values instead of editors (user without the write permission, §12.4.1). */
  readOnly?: boolean;
  /** Title of the card with the attributes that are in no group; default "Attributes". */
  title?: string;
  /** Variant editor: selection attributes first in a "Variant options" card. */
  variantOptions?: boolean;
  /** Server errors (§9.6) by attribute id, already in words. */
  serverErrors?: Readonly<Record<string, string>>;
  /** A save was attempted: every client problem shows and the summary banner appears. */
  showErrors?: boolean;
  /** Names of the attributes a publish attempt reported missing (`REQUIRED_ATTRIBUTES_MISSING`). */
  publishMissing?: readonly string[];
  /** Attribute ids whose value is the default set on create ("Default" chip). */
  defaults?: ReadonlySet<string>;
  /** Attribute ids whose held value fails the current rules, with the reason. */
  stale?: Readonly<Record<string, string>>;
  /** Shown with the empty state ("Edit product type" link). */
  emptyAction?: ReactNode;
  /** In the header of the first card, the empty one included ("Add attribute"). */
  action?: ReactNode;
};

const fieldId = (attribute: Attribute) => `attr-${attribute.id}`;

/** Client problems by attribute id (§12.4.1 validation timing); `publish` adds missing required values. */
export function validateAttributes(
  assignments: readonly RendererAssignment[],
  values: Readonly<Record<string, AttributeDraft>>,
  options: { publish: boolean },
): Record<string, Problem> {
  const problems: Record<string, Problem> = {};
  for (const assignment of assignments) {
    const draft = values[assignment.attribute.id] ?? emptyDraft(assignment.attribute);
    const problem = validateDraft(assignment.attribute, draft, {
      publish: options.publish,
      required: assignment.required,
    });
    if (problem) problems[assignment.attribute.id] = problem;
  }
  return problems;
}

type Section = {
  key: string;
  title: string;
  group: RendererGroup | null;
  rows: RendererAssignment[];
  option?: boolean;
};

/** Cards per group in group order (ungrouped first), rows by assignment order (§12.4.1). */
function sections(
  assignments: readonly RendererAssignment[],
  groups: readonly RendererGroup[],
  titles: { ungrouped: string; options: string },
  variantOptions: boolean,
): Section[] {
  const ordered = [...assignments].sort((a, b) => a.sort_order - b.sort_order);
  const result: Section[] = [];
  const options = variantOptions ? ordered.filter((row) => row.is_variant_selection === true) : [];
  if (options.length > 0) {
    result.push({
      key: 'options',
      title: titles.options,
      group: null,
      rows: options,
      option: true,
    });
  }
  const rest = ordered.filter((row) => !options.includes(row));
  const ungrouped = rest.filter((row) => row.group === null);
  if (ungrouped.length > 0) {
    result.push({ key: 'ungrouped', title: titles.ungrouped, group: null, rows: ungrouped });
  }
  const byId = new Map(groups.map((group) => [group.id, group]));
  const seen = new Map<string, Section>();
  for (const row of rest) {
    if (row.group === null) continue;
    let section = seen.get(row.group.id);
    if (!section) {
      section = {
        key: row.group.id,
        title: row.group.name,
        group: byId.get(row.group.id) ?? {
          id: row.group.id,
          sort_order: Number.MAX_SAFE_INTEGER,
          is_collapsed_by_default: false,
        },
        rows: [],
      };
      seen.set(row.group.id, section);
    }
    section.rows.push(row);
  }
  result.push(
    ...[...seen.values()].sort(
      (a, b) =>
        (a.group?.sort_order ?? 0) - (b.group?.sort_order ?? 0) || a.title.localeCompare(b.title),
    ),
  );
  return result;
}

const filledCount = (
  rows: readonly RendererAssignment[],
  values: Readonly<Record<string, AttributeDraft>>,
) =>
  rows.filter((row) => {
    const draft = values[row.attribute.id];
    return draft !== undefined && !isEmptyDraft(draft);
  }).length;

type RowProps = {
  assignment: RendererAssignment;
  draft: AttributeDraft;
  props: AttributeRendererProps;
  option: boolean;
};

function AttributeRow({ assignment, draft, props, option }: RowProps) {
  const t = useT();
  const format = useFormat();
  const [touched, setTouched] = useState(false);
  const { attribute, required } = assignment;
  const id = fieldId(attribute);
  const Icon = INPUT_TYPE_ICONS[attribute.input_type];
  const problem =
    touched || props.showErrors === true
      ? validateDraft(attribute, draft, { publish: false, required })
      : null;
  const publishFailed =
    props.publishMissing?.includes(attribute.name) === true && !satisfiesRequired(attribute, draft);
  const missing = required && !satisfiesRequired(attribute, draft);
  const serverError = props.serverErrors?.[attribute.id];
  const error =
    serverError ??
    (problem ? t(problem.message, problem.params) : undefined) ??
    (publishFailed ? t(m.errors.required) : undefined);
  const stale = props.stale?.[attribute.id];
  const errorId = `${id}-error`;
  const helpId = `${id}-help`;
  return (
    <div
      className={cn(
        'grid grid-cols-1 gap-x-4 gap-y-1 border-l-2 border-l-transparent py-2.5 pl-3 sm:grid-cols-[minmax(9rem,13rem)_minmax(0,1fr)]',
        missing && !error && 'border-l-warn-dot',
        error !== undefined && 'border-l-bad-dot',
      )}
      data-testid={`attribute-row-${attribute.slug}`}
    >
      <div className="flex flex-wrap items-center gap-1.5 self-start sm:min-h-8">
        <Icon aria-hidden="true" className="text-muted-fg size-3.5 shrink-0" />
        <label htmlFor={id} className="text-sm font-medium">
          {attribute.name}
        </label>
        {required ? (
          <Tooltip content={t(m.requiredTooltip)}>
            <span className="text-bad-fg text-sm" aria-label={t(m.requiredTooltip)}>
              {t(m.requiredStar)}
            </span>
          </Tooltip>
        ) : null}
        {attribute.help_text ? (
          <Tooltip content={attribute.help_text}>
            <Button
              variant="ghost"
              size="sm"
              className="h-5 px-1"
              aria-label={t(m.helpLabel, { name: attribute.name })}
            >
              <Info aria-hidden="true" className="text-muted-fg size-3.5" />
            </Button>
          </Tooltip>
        ) : null}
        {option ? (
          <StatusBadge tone="neutral">
            <Lock aria-hidden="true" className="size-3" />
            {t(m.option)}
          </StatusBadge>
        ) : null}
        {props.defaults?.has(attribute.id) === true ? (
          <StatusBadge tone="neutral">{t(m.defaultChip)}</StatusBadge>
        ) : null}
        {stale === undefined ? null : (
          <Tooltip content={t(m.staleValue, { reason: stale })}>
            <span aria-label={t(m.staleValue, { reason: stale })}>
              <AlertTriangle aria-hidden="true" className="text-warn-fg size-3.5" />
            </span>
          </Tooltip>
        )}
        {missing && error === undefined ? (
          <span className="text-warn-fg text-xs">{t(m.requiredToPublish)}</span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col justify-center gap-1">
        {props.readOnly === true ? (
          <p id={id} className="text-sm">
            {displayDraft(
              attribute,
              draft,
              { date: (iso) => format.date(iso), dateTime: (iso) => format.dateTime(iso) },
              { yes: t(m.yes), no: t(m.no) },
            ) || t(m.emptyValue)}
          </p>
        ) : (
          <AttributeEditor
            attribute={attribute}
            draft={draft}
            id={id}
            label={attribute.name}
            invalid={error !== undefined}
            describedBy={
              [error === undefined ? null : errorId, attribute.help_text ? helpId : null]
                .filter(Boolean)
                .join(' ') || undefined
            }
            isOption={option}
            context={props.context}
            onBlur={() => {
              setTouched(true);
            }}
            onChange={(next) => {
              props.onChange?.(attribute.id, next);
            }}
          />
        )}
        {attribute.help_text ? (
          <p id={helpId} className="text-muted-fg text-xs">
            {attribute.help_text}
          </p>
        ) : null}
        {error === undefined ? null : (
          <p id={errorId} role="alert" className="text-bad-fg text-xs">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The attribute field renderer (F06 §12.4): one card per attribute group, rows in type order,
 * an editor per input type, client validation on blur and on save, the publish-gate display and
 * a read-only mode. Values are controlled by the host (a form owns them).
 */
export function AttributeRenderer(props: AttributeRendererProps) {
  const t = useT();
  const { context, assignments, groups, values } = props;
  const collapse = useCollapsedGroups(context.client, context.client.environmentId);
  if (assignments.length === 0) {
    return (
      <Card title={props.title ?? t(m.ungrouped)} actions={props.action}>
        <div className="text-muted-fg flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <p>{t(m.empty)}</p>
          {props.emptyAction}
        </div>
      </Card>
    );
  }
  const list = sections(
    assignments,
    groups,
    { ungrouped: props.title ?? t(m.ungrouped), options: t(m.variantOptions) },
    props.variantOptions === true,
  );
  const problems =
    props.showErrors === true ? validateAttributes(assignments, values, { publish: false }) : {};
  const failing = assignments.filter(
    (row) => problems[row.attribute.id] !== undefined || props.serverErrors?.[row.attribute.id],
  );
  return (
    <div className="flex flex-col gap-4">
      {failing.length > 0 ? (
        <div role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          <p>{t(m.fixBanner, { count: failing.length })}</p>
          <ul className="flex flex-wrap gap-x-3">
            {failing.map((row) => (
              <li key={row.attribute.id}>
                <a className="underline" href={`#${fieldId(row.attribute)}`}>
                  {row.attribute.name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      {props.publishMissing && props.publishMissing.length > 0 ? (
        <p role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          {t(m.publishBanner, { names: props.publishMissing.join(', ') })}
        </p>
      ) : null}
      {list.map((section, index) => {
        const group = section.group;
        return (
          <Card
            key={section.key}
            title={section.title}
            actions={
              <span className="flex items-center gap-3">
                <span className="text-muted-fg num text-xs">
                  {t(m.filled, {
                    filled: filledCount(section.rows, values),
                    total: section.rows.length,
                  })}
                </span>
                {index === 0 ? props.action : null}
              </span>
            }
            {...(group
              ? {
                  collapsed: collapse.isCollapsed(group.id, group.is_collapsed_by_default),
                  onCollapsedChange: (collapsed: boolean) => {
                    collapse.setCollapsed(group.id, collapsed);
                  },
                }
              : {})}
          >
            <div className="divide-border -my-1 flex flex-col divide-y">
              {section.rows.map((row) => (
                <AttributeRow
                  key={row.attribute.id}
                  assignment={row}
                  draft={values[row.attribute.id] ?? emptyDraft(row.attribute)}
                  props={props}
                  option={section.option === true}
                />
              ))}
            </div>
          </Card>
        );
      })}
    </div>
  );
}
