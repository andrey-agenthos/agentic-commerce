import { useState, type ReactNode } from 'react';
import { useFormState, type Control } from 'react-hook-form';
import { useT } from '../i18n';
import { formMessages } from './messages';

/** Dirty state and error count of the fields inside one card (12.8: dot and badge on the header). */
export function useCardState(control: Control<never>, fields: readonly string[]) {
  const { dirtyFields, errors } = useFormState({ control });
  const inside = (name: string) =>
    fields.some((field) => name === field || name.startsWith(`${field}.`));
  const dirty = fields.some((field) => {
    const value = (dirtyFields as Record<string, unknown>)[field];
    return value !== undefined && value !== false && JSON.stringify(value) !== '{}';
  });
  const errorCount = Object.keys(errors).filter(inside).length;
  return { dirty, errorCount };
}

type CardProps = {
  title: string;
  description?: string;
  /** Names of the form fields inside the card; the header shows their dirty and error state. */
  fields?: readonly string[];
  control?: Control;
  collapsible?: boolean;
  children: ReactNode;
};

function CardHeader({
  title,
  dirty,
  errorCount,
  collapsed,
  onToggle,
}: {
  title: string;
  dirty: boolean;
  errorCount: number;
  collapsed: boolean | null;
  onToggle: () => void;
}) {
  const t = useT();
  return (
    <div className="flex items-center gap-2">
      <h2 className="flex-1 text-sm font-semibold">{title}</h2>
      {dirty ? (
        <span
          role="img"
          aria-label={t(formMessages.cardChanged)}
          className="bg-warn-dot size-2 rounded-full"
        />
      ) : null}
      {errorCount > 0 ? (
        <span className="bg-bad-bg text-bad-fg rounded-full px-2 text-xs">
          {t(formMessages.cardErrors, { count: errorCount })}
        </span>
      ) : null}
      {collapsed === null ? null : (
        <button
          type="button"
          aria-expanded={!collapsed}
          className="text-muted-fg text-xs underline"
          onClick={onToggle}
        >
          {t(collapsed ? formMessages.expand : formMessages.collapse)}
        </button>
      )}
    </div>
  );
}

function StatefulHeader(props: {
  control: Control;
  fields: readonly string[];
  title: string;
  collapsed: boolean | null;
  onToggle: () => void;
}) {
  const state = useCardState(props.control as unknown as Control<never>, props.fields);
  return (
    <CardHeader
      title={props.title}
      dirty={state.dirty}
      errorCount={state.errorCount}
      collapsed={props.collapsed}
      onToggle={props.onToggle}
    />
  );
}

/** A page card: title, optional description, content; optionally collapsible (12.8). */
export function Card({
  title,
  description,
  fields,
  control,
  collapsible = false,
  children,
}: CardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const toggle = () => {
    setCollapsed(!collapsed);
  };
  const state = collapsible ? collapsed : null;
  return (
    <section
      className="bg-panel border-border flex flex-col gap-3 rounded-lg border p-4"
      aria-label={title}
    >
      {control && fields ? (
        <StatefulHeader
          control={control}
          fields={fields}
          title={title}
          collapsed={state}
          onToggle={toggle}
        />
      ) : (
        <CardHeader
          title={title}
          dirty={false}
          errorCount={0}
          collapsed={state}
          onToggle={toggle}
        />
      )}
      {description ? <p className="text-muted-fg text-sm">{description}</p> : null}
      {collapsed ? null : children}
    </section>
  );
}
