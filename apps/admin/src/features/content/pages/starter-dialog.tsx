import { ApiRequestError, callOperation, operationQueryOptions } from '@commerce/api-client';
import {
  PAGE_TYPE_STARTER_VALUES,
  pageTypeInstallStarter,
  pageTypeList,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, Dialog, useToast } from '../../../shared/ui';
import { contentMessages as m } from '../lib/messages';

const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Starter = (typeof PAGE_TYPE_STARTER_VALUES)[number];

/** The page type slug each starter creates (F21 §9.1). */
export const STARTER_SLUGS: Record<Starter, string> = {
  blog_post: 'blog-post',
  author: 'author',
  size_guide: 'size-guide',
  store_location: 'store-location',
  faq: 'faq',
  landing_page: 'landing-page',
};

/** F21 §12.1 "Install starter models": checkbox cards; models whose slug exists show "Installed". */
export function StarterDialog({ onClose }: { onClose: () => void }) {
  const t = useT();
  const toast = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: existing } = useQuery(
    operationQueryOptions(client, pageTypeList, {
      filter: { slug: { in: Object.values(STARTER_SLUGS) } },
      first: 20,
    }),
  );
  const installed = new Set((existing?.items ?? []).map((type) => type.slug));
  const [picked, setPicked] = useState<ReadonlySet<Starter>>(new Set());
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  const install = async () => {
    setBusy(true);
    setProblem(null);
    try {
      const result = await callOperation(client, pageTypeInstallStarter, {
        templates: PAGE_TYPE_STARTER_VALUES.filter((template) => picked.has(template)),
      });
      await queryClient.invalidateQueries();
      toast.show({ message: t(m.types.starter.done, { count: result.created.length }) });
      for (const skipped of result.skipped) {
        toast.show({
          message: t(m.types.starter.skipped, {
            name: t(m.types.starter.templates[skipped.template]),
            reason: skipped.reason,
            attribute: skipped.attribute ?? '',
          }),
          durationMs: 10_000,
        });
      }
      onClose();
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.types.starter.failed));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      variant="large"
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.types.starter.title)}
      description={t(m.types.starter.description)}
      footer={
        <div className="ml-auto flex gap-2">
          <Button type="button" onClick={onClose}>
            {t(m.types.starter.cancel)}
          </Button>
          <Button
            type="button"
            variant="primary"
            disabled={busy || picked.size === 0}
            onClick={() => {
              void install();
            }}
          >
            {t(m.types.starter.install)}
          </Button>
        </div>
      }
    >
      {problem ? (
        <p role="alert" className="text-bad-fg mb-3 text-sm">
          {problem}
        </p>
      ) : null}
      <ul className="grid gap-2 sm:grid-cols-2">
        {PAGE_TYPE_STARTER_VALUES.map((template) => {
          const done = installed.has(STARTER_SLUGS[template]);
          const id = `starter-${template}`;
          return (
            <li key={template} className="border-border flex gap-3 rounded-md border p-3">
              <Checkbox
                id={id}
                className="mt-0.5"
                disabled={done || busy}
                checked={done || picked.has(template)}
                onCheckedChange={(checked) => {
                  setPicked((previous) => {
                    const next = new Set(previous);
                    if (checked) next.add(template);
                    else next.delete(template);
                    return next;
                  });
                }}
              />
              <label htmlFor={id} className="flex flex-col gap-1 text-sm">
                <span className="font-medium">
                  {t(m.types.starter.templates[template])}
                  {done ? (
                    <span className="text-muted-fg ml-2 text-xs">
                      {t(m.types.starter.installed)}
                    </span>
                  ) : null}
                </span>
                <span className="text-muted-fg text-xs">
                  {t(m.types.starter.details[template])}
                </span>
              </label>
            </li>
          );
        })}
      </ul>
    </Dialog>
  );
}
