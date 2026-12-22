import { ApiRequestError, callOperation } from '@commerce/api-client';
import { hostedCheckoutPermalinkBuild, variantList } from '@commerce/contracts';
import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, Link, useRouter } from '@tanstack/react-router';
import { useId, useState } from 'react';
import { Field } from '../../../shared/form';
import { EntityPicker } from '../../../shared/inputs';
import { useT } from '../../../shared/i18n';
import { Button, Input, PageHeader, Select, Textarea } from '../../../shared/ui';
import { hostedCheckoutSettingsQuery } from '../api/queries';
import { hostedCheckoutMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/settings/checkout/hosted_/links');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

type Line = { variant_id: string; label: string; quantity: number };
type Built = { url: string; html_snippet: string; warnings: { code: string; ref: string }[] };

/**
 * F30 §12.3 the link builder: a channel, variants with quantities and an optional code become a
 * cart permalink (§8.7) and an HTML button snippet through `hosted_checkout.permalink_build`.
 */
export function LinkBuilderPage() {
  const t = useT();
  const router = useRouter();
  const params = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const { data: settings } = useSuspenseQuery(hostedCheckoutSettingsQuery(api, environmentId));
  const [channelId, setChannelId] = useState(settings.channels[0]?.channel_id ?? '');
  const [lines, setLines] = useState<Line[]>([]);
  const [code, setCode] = useState('');
  const [built, setBuilt] = useState<Built | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const codeId = useId();
  const urlId = useId();
  const snippetId = useId();
  const hostedHref = `/${params.orgSlug}/${params.storeSlug}/${params.envSlug}/settings/checkout/hosted`;

  const build = async () => {
    setBusy(true);
    setProblem(null);
    setBuilt(null);
    try {
      setBuilt(
        await callOperation(client, hostedCheckoutPermalinkBuild, {
          channel_id: channelId,
          items: lines.map((line) => ({ variant_id: line.variant_id, quantity: line.quantity })),
          ...(code.trim() === '' ? {} : { code: code.trim() }),
        }),
      );
    } catch (error) {
      const first = error instanceof ApiRequestError ? error.body?.errors[0] : undefined;
      setProblem(first?.message ?? t(m.failed));
    } finally {
      setBusy(false);
    }
  };

  const labelOf = (ref: string) => lines.find((line) => line.variant_id === ref)?.label ?? ref;

  return (
    <>
      <PageHeader title={t(m.builder.title)} />
      <div className="flex max-w-3xl flex-col gap-6 p-6 text-sm">
        <p className="text-muted-fg flex flex-wrap gap-1">
          <span>{t(m.builder.description)}</span>
          <Link to={hostedHref} className="underline">
            {t(m.title)}
          </Link>
        </p>
        {!settings.cart_permalinks_enabled ? (
          <p role="status" className="bg-warn-bg text-warn-fg rounded px-3 py-2">
            {t(m.builder.disabled)}
          </p>
        ) : null}
        <section className="border-border flex flex-col gap-4 rounded-lg border p-5">
          {settings.channels.length > 1 ? (
            <Select
              aria-label={t(m.builder.channel)}
              value={channelId}
              onValueChange={(value) => {
                setChannelId(value);
                setBuilt(null);
              }}
              options={settings.channels.map((channel) => ({
                value: channel.channel_id,
                label: channel.channel_slug,
              }))}
            />
          ) : null}
          <EntityPicker
            label={t(m.builder.add)}
            value={[]}
            queryKey={['link-builder-variants']}
            search={async (search) => {
              const page = await callOperation(client, variantList, { first: 20, search });
              return page.items.map((item) => ({
                id: item.id,
                label: item.display_name,
                secondary: item.sku ?? undefined,
              }));
            }}
            onChange={(picked) => {
              const option = picked[0];
              if (!option) return;
              setBuilt(null);
              setLines((previous) =>
                previous.some((line) => line.variant_id === option.id)
                  ? previous
                  : [...previous, { variant_id: option.id, label: option.label, quantity: 1 }],
              );
            }}
          />
          {lines.length > 0 ? (
            <ul className="flex flex-col gap-2">
              {lines.map((line) => (
                <li key={line.variant_id} className="flex items-center justify-between gap-3">
                  <span className="min-w-0">{line.label}</span>
                  <span className="flex items-center gap-2">
                    <Input
                      className="w-20"
                      inputMode="numeric"
                      aria-label={t(m.builder.quantity, { name: line.label })}
                      value={String(line.quantity)}
                      onChange={(event) => {
                        const value = Number(event.target.value);
                        if (!Number.isInteger(value) || value < 1 || value > 999) return;
                        setBuilt(null);
                        setLines((previous) =>
                          previous.map((item) =>
                            item.variant_id === line.variant_id
                              ? { ...item, quantity: value }
                              : item,
                          ),
                        );
                      }}
                    />
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => {
                        setBuilt(null);
                        setLines((previous) =>
                          previous.filter((item) => item.variant_id !== line.variant_id),
                        );
                      }}
                    >
                      {t(m.builder.remove)}
                    </Button>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-muted-fg">{t(m.builder.empty)}</p>
          )}
          <Field id={codeId} label={t(m.builder.code)} hint={t(m.builder.codeHint)}>
            <Input
              id={codeId}
              value={code}
              maxLength={100}
              onChange={(event) => {
                setCode(event.target.value);
                setBuilt(null);
              }}
            />
          </Field>
          <div>
            <Button
              variant="primary"
              disabled={busy || lines.length === 0 || channelId === ''}
              onClick={() => {
                void build();
              }}
            >
              {t(m.builder.build)}
            </Button>
          </div>
          {problem ? (
            <p role="alert" className="text-bad-fg">
              {problem}
            </p>
          ) : null}
        </section>
        {built ? (
          <section className="border-border flex flex-col gap-4 rounded-lg border p-5">
            <Field id={urlId} label={t(m.builder.url)}>
              <div className="flex gap-2">
                <Input id={urlId} readOnly value={built.url} />
                <Button
                  onClick={() => {
                    void navigator.clipboard.writeText(built.url);
                  }}
                >
                  {t(m.builder.copy)}
                </Button>
              </div>
            </Field>
            <Field id={snippetId} label={t(m.builder.snippet)}>
              <Textarea id={snippetId} readOnly rows={3} value={built.html_snippet} />
            </Field>
            <div>
              <Button
                onClick={() => {
                  void navigator.clipboard.writeText(built.html_snippet);
                }}
              >
                {t(m.builder.copySnippet)}
              </Button>
            </div>
            {built.warnings.length > 0 ? (
              <ul className="text-warn-fg">
                {built.warnings.map((warning) => (
                  <li key={`${warning.code}-${warning.ref}`}>
                    {warning.code === 'VARIANT_NOT_PURCHASABLE'
                      ? t(m.builder.notPurchasable, { name: labelOf(warning.ref) })
                      : t(m.builder.notFound, { name: labelOf(warning.ref) })}
                  </li>
                ))}
              </ul>
            ) : null}
          </section>
        ) : null}
      </div>
    </>
  );
}
