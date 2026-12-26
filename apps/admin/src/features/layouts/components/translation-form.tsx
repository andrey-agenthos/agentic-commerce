import { callOperation } from '@commerce/api-client';
import {
  storefrontLayoutTranslate,
  type LayoutAllowedActions,
  type LayoutTranslation,
  type StorefrontLayout,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { docFromBlocks } from '../../attributes';
import { Card, UnsavedChangesDialog, useUnsavedGuard } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { RichTextEditor } from '../../../shared/inputs';
import { Button, ErrorPanel, StatusBadge, useFailureToast, useToast } from '../../../shared/ui';
import { layoutTranslationQuery, refreshLayouts } from '../api/queries';
import { documentOf } from '../lib/draft';
import { layoutsMessages as m } from '../lib/messages';
import { translatableNodes, type TranslatableText } from '../lib/translation';
import type { FieldEnv } from './field-support';
import { ValueField } from './value-field';

type Props = {
  layout: StorefrontLayout;
  allowed: LayoutAllowedActions;
  locale: string;
  defaultLocale: string;
  canWrite: boolean;
  env: FieldEnv;
};

/** The texts of a layout in another language, beside the original (F27 §12.3). */
export function TranslationForm(props: Props) {
  const translation = useQuery(
    layoutTranslationQuery(props.env.client, props.layout.id, props.locale),
  );
  if (translation.isError) {
    return <ErrorPanel error={translation.error} onRetry={() => void translation.refetch()} />;
  }
  if (!translation.data) return null;
  return <TranslationTexts {...props} translation={translation.data.translation ?? null} />;
}

const isEmpty = (value: unknown) => value === undefined || value === null || value === '';

type Changes = Readonly<Record<string, Readonly<Record<string, unknown>>>>;

function TranslationTexts({
  layout,
  allowed,
  locale,
  defaultLocale,
  canWrite,
  env,
  translation,
}: Props & { translation: LayoutTranslation | null }) {
  const t = useT();
  const toast = useToast();
  const failureToast = useFailureToast();
  const queryClient = useQueryClient();
  const [changes, setChanges] = useState<Changes>({});
  const [saving, setSaving] = useState(false);
  const dirty = Object.keys(changes).length > 0;
  const guard = useUnsavedGuard(dirty);
  // Nothing to translate where the original is empty, unless an old translation is still there.
  const nodes = translatableNodes(documentOf(layout), allowed, env.language)
    .map((node) => ({
      ...node,
      texts: node.texts.filter(
        (text) =>
          !isEmpty(text.original) || translation?.values[node.id]?.[text.path] !== undefined,
      ),
    }))
    .filter((node) => node.texts.length > 0);

  const save = async (status: 'draft' | 'published') => {
    setSaving(true);
    try {
      await callOperation(env.client, storefrontLayoutTranslate, {
        id: layout.id,
        locale,
        values: changes,
        status,
      });
      await refreshLayouts(queryClient);
      setChanges({});
      toast.show({ message: t(status === 'draft' ? m.translation.saved : m.translation.ready) });
    } catch (error) {
      failureToast(error);
    }
    setSaving(false);
  };

  if (nodes.length === 0) {
    return <p className="text-muted-fg text-sm">{t(m.translation.nothing)}</p>;
  }
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <StatusBadge
          tone={translation === null ? 'neutral' : translation.status === 'draft' ? 'info' : 'ok'}
        >
          {t(
            translation === null
              ? m.translation.missing
              : translation.status === 'draft'
                ? m.translation.draft
                : m.translation.readyBadge,
          )}
        </StatusBadge>
        <p className="text-muted-fg flex-1 text-sm">
          {t(m.translation.help, { locale: defaultLocale })}
        </p>
        {canWrite ? (
          <>
            <Button disabled={saving || !dirty} onClick={() => void save('draft')}>
              {t(m.translation.save)}
            </Button>
            <Button
              variant="primary"
              disabled={saving || (!dirty && translation?.status !== 'draft')}
              onClick={() => void save('published')}
            >
              {t(m.translation.publish)}
            </Button>
          </>
        ) : null}
      </div>
      {nodes.map((node) => (
        <Card key={node.id} title={node.title}>
          {node.texts.map((text) => {
            const saved = translation?.values[node.id]?.[text.path];
            const changed = changes[node.id];
            const touched = changed !== undefined && text.path in changed;
            return (
              <div key={text.path} className="grid gap-3 md:grid-cols-2">
                <Original text={text} />
                <div className="flex flex-col gap-1">
                  <ValueField
                    path={text.path}
                    label={text.label}
                    // Required is a rule of the original; a missing translation falls back to it.
                    spec={{ ...text.spec, required: false }}
                    value={touched ? changed[text.path] : saved?.value}
                    disabled={!canWrite}
                    problems={{}}
                    env={env}
                    onChange={(value) => {
                      setChanges((current) => ({
                        ...current,
                        [node.id]: { ...current[node.id], [text.path]: value },
                      }));
                    }}
                  />
                  {saved?.outdated && !touched ? (
                    <StatusBadge tone="warn" className="self-start">
                      {t(m.translation.outdated)}
                    </StatusBadge>
                  ) : null}
                </div>
              </div>
            );
          })}
        </Card>
      ))}
      <UnsavedChangesDialog guard={guard} />
    </div>
  );
}

/** The value in the main language, read-only. */
function Original({ text }: { text: TranslatableText }) {
  const t = useT();
  return (
    <div className="bg-subtle flex min-w-0 flex-col gap-1 self-start rounded p-3 text-sm">
      <span className="text-muted-fg text-xs">{t(m.translation.original)}</span>
      {isEmpty(text.original) ? (
        <span className="text-muted-fg">{t(m.translation.emptyOriginal)}</span>
      ) : typeof text.original === 'string' ? (
        <span className="break-words whitespace-pre-wrap">{text.original}</span>
      ) : text.spec.type === 'rich_text' ? (
        <RichTextEditor label={text.label} value={docFromBlocks(text.original)} readOnly />
      ) : (
        <span>{text.label}</span>
      )}
    </div>
  );
}
