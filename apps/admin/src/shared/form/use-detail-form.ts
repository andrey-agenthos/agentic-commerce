import { ApiRequestError } from '@commerce/api-client';
import { zodResolver } from '@hookform/resolvers/zod';
import { useState } from 'react';
import { useForm, type FieldValues, type Resolver, type UseFormReturn } from 'react-hook-form';
import type { z } from 'zod';
import { mapApiErrors, toFormPath, type FormError } from './error-mapping';
import { changedFields, threeWayMerge, type FormValues } from './merge';

/** What the framework needs from a versioned resource (BR-F25-50). */
export type VersionedResource = { version: number };

export type SaveRequest<V, R = unknown> = {
  values: V;
  /** The loaded resource the changes are measured against (nested fields saved by other operations). */
  base: R;
  /** Top-level fields that differ from the loaded snapshot (the update's changes). */
  changed: string[];
  expectedVersion: number;
  /** One per form: a retried create sends the same key (BR-F25-50). */
  idempotencyKey: string;
};

export type ConflictState<R> = {
  /** What the user typed. */
  mine: FormValues;
  /** The server's latest, as form values. */
  theirs: FormValues;
  /** Fields only they changed (already taken). */
  merged: Record<string, unknown>;
  conflicts: string[];
  latest: R;
};

export type DetailFormOptions<V extends FieldValues, R extends VersionedResource> = {
  /** The loaded resource. Key the component by its id so another entity starts a new form. */
  resource: R;
  toValues: (resource: R) => V;
  /** The contract schema (FE-60), applied to `toPayload(values)`. */
  schema: z.ZodType;
  toPayload?: (values: V) => unknown;
  save: (request: SaveRequest<V, R>) => Promise<R>;
  /** Reads the latest server state after a conflict (F25 8.5). */
  fetchLatest?: () => Promise<R>;
  /** Collections that merge row by row: field → row identity key. */
  rowKeys?: Readonly<Record<string, string>>;
  /** Who changed the resource, for "Merged changes from {actor}" and the dialog title. */
  actorOf?: (resource: R) => { name: string; at: string } | null;
  onSaved?: (saved: R) => void;
  /** Rules the contract schema cannot express (metadata limits, duplicate keys): form path → message. */
  validate?: (values: V) => readonly { name: string; message: string }[];
  /** Is there an input for this form path? Default: the path exists in the values. */
  isRendered?: (path: string) => boolean;
};

type Summary = { errors: FormError[]; requestId: string | null };

function setIn(target: Record<string, unknown>, path: string, value: unknown): void {
  const keys = path.split('.');
  let current = target;
  for (const key of keys.slice(0, -1)) {
    current[key] ??= {};
    current = current[key] as Record<string, unknown>;
  }
  current[keys.at(-1) ?? path] = value;
}

function existsIn(values: unknown, path: string): boolean {
  let current: unknown = values;
  for (const key of path.split('.')) {
    if (typeof current !== 'object' || current === null || !(key in current)) return false;
    current = (current as Record<string, unknown>)[key];
  }
  return true;
}

/**
 * The form side of a detail or create page: React Hook Form on the contract schema, dirty
 * tracking, save with `expected_version`, API error mapping (8.11) and conflict resolution (8.5).
 */
export function useDetailForm<V extends FieldValues, R extends VersionedResource>(
  options: DetailFormOptions<V, R>,
) {
  const { toValues, schema, save, fetchLatest, onSaved, rowKeys, actorOf } = options;
  const [loaded, setLoaded] = useState(options.resource);
  const [saving, setSaving] = useState(false);
  const [summary, setSummary] = useState<Summary>({ errors: [], requestId: null });
  const [conflict, setConflict] = useState<ConflictState<R> | null>(null);
  const [mergedFrom, setMergedFrom] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState<{ count: number; message: string } | null>(null);
  const [idempotencyKey] = useState(() => crypto.randomUUID());

  const resolver: Resolver<V> = (values, context, resolverOptions) => {
    const issues = options.validate?.(values) ?? [];
    if (issues.length > 0) {
      const errors: Record<string, unknown> = {};
      for (const issue of issues)
        setIn(errors, issue.name, { type: 'validate', message: issue.message });
      return Promise.resolve({ values: {}, errors } as never);
    }
    return (zodResolver(schema as never) as unknown as Resolver<V>)(
      (options.toPayload ? options.toPayload(values) : values) as V,
      context,
      resolverOptions,
    );
  };
  const form: UseFormReturn<V> = useForm<V>({
    defaultValues: toValues(options.resource) as never,
    resolver,
  });

  const isRendered = (path: string) =>
    options.isRendered ? options.isRendered(path) : existsIn(form.getValues(), path);

  /** Sends `values` on top of `base` (version and snapshot); resolves conflicts as 8.5 describes. */
  const send = async (values: V, base: R, retried: boolean): Promise<void> => {
    try {
      const saved = await save({
        values,
        base,
        changed: changedFields(toValues(base), values),
        expectedVersion: base.version,
        idempotencyKey,
      });
      form.reset(toValues(saved));
      setLoaded(saved);
      setConflict(null);
      setSummary({ errors: [], requestId: null });
      onSaved?.(saved);
    } catch (failure) {
      if (!(failure instanceof ApiRequestError)) throw failure;
      if (failure.code === 'CONFLICT' && fetchLatest && !retried) {
        await resolveConflict(values, base, await fetchLatest());
        return;
      }
      const items = failure.body?.errors ?? [];
      const mapped = mapApiErrors(items, isRendered);
      for (const item of mapped.fields) {
        form.setError(item.name as never, { type: 'server', message: item.message });
      }
      const form_ =
        items.length === 0
          ? [{ code: failure.code ?? 'UNKNOWN', message: failure.message }]
          : mapped.form;
      setSummary({ errors: form_, requestId: failure.requestId });
      const first = mapped.fields[0];
      if (first) {
        form.setFocus(first.name as never);
        setAnnouncement({ count: mapped.fields.length, message: first.message });
      }
    }
  };

  const resolveConflict = async (mine: V, base: R, latest: R) => {
    const result = threeWayMerge(toValues(base), mine, toValues(latest), rowKeys);
    if (result.conflicts.length === 0) {
      setMergedFrom(actorOf?.(latest)?.name ?? '');
      await send(result.merged as V, latest, true);
      return;
    }
    setConflict({
      mine,
      theirs: toValues(latest),
      merged: result.merged,
      conflicts: result.conflicts,
      latest,
    });
  };

  const submit = form.handleSubmit(
    async () => {
      setSaving(true);
      setMergedFrom(null);
      try {
        // The resolver hands back the parsed payload; the form's own values are what we merge and send.
        await send(form.getValues(), loaded, false);
      } finally {
        setSaving(false);
      }
    },
    (errors) => {
      const names = Object.keys(errors);
      const first = names[0];
      if (first) {
        form.setFocus(first as never);
        const message = (errors[first] as { message?: string } | undefined)?.message ?? '';
        setAnnouncement({ count: names.length, message });
      }
    },
  );

  return {
    form,
    loaded,
    saving,
    summary,
    announcement,
    mergedFrom,
    conflict,
    submit,
    /**
     * Takes a newer server state (a status change, media saved by their own operations) as the
     * base of the next save without touching what the user has typed.
     */
    adopt: (latest: R) => {
      setLoaded(latest);
    },
    /** Back to the loaded snapshot. */
    discard: () => {
      form.reset(toValues(loaded));
      setSummary({ errors: [], requestId: null });
      setMergedFrom(null);
    },
    /** Applies the user's choices in the conflict dialog and saves on top of the latest version. */
    resolve: async (choices: Readonly<Record<string, 'mine' | 'theirs'>>) => {
      if (!conflict) return;
      const values = { ...conflict.merged } as Record<string, unknown>;
      for (const field of conflict.conflicts) {
        values[field] = choices[field] === 'theirs' ? conflict.theirs[field] : conflict.mine[field];
      }
      setSaving(true);
      try {
        await send(values as V, conflict.latest, true);
      } finally {
        setSaving(false);
      }
    },
    /** "Overwrite with mine": keeps every field of the user's, on top of the latest version. */
    overwrite: async () => {
      if (!conflict) return;
      setSaving(true);
      try {
        await send(conflict.mine as V, conflict.latest, true);
      } finally {
        setSaving(false);
      }
    },
    /** "Discard my changes": reload the latest. */
    discardForLatest: () => {
      if (!conflict) return;
      form.reset(toValues(conflict.latest));
      setLoaded(conflict.latest);
      setConflict(null);
    },
    pathOf: toFormPath,
  };
}

export type DetailForm<V extends FieldValues, R extends VersionedResource> = ReturnType<
  typeof useDetailForm<V, R>
>;
