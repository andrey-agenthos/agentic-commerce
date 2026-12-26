import { callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  pagePreviewToken,
  pageRotatePreviewSecret,
  type DashboardContext,
  type Page,
} from '@commerce/contracts';
import { useState } from 'react';
import { Field } from '../../../shared/form';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, Dialog, Input, Select, useToast } from '../../../shared/ui';
import { contentMessages } from '../lib/messages';

const m = contentMessages.preview;
const HOURS = [1, 24] as const;

type Link = { preview_url: string | null; expires_at: string };

type SurfaceProps = {
  channels: DashboardContext['channels'];
  canRevoke: boolean;
  open: boolean;
  onOpenChange: (open: boolean) => void;
};

/** F21 §12.4 **Preview**: a link that shows the saved page in the shop before it is published. */
export function PagePreviewDialog({
  page,
  client,
  ...surface
}: SurfaceProps & { page: Page; client: ApiClientOptions }) {
  const t = useT();
  return (
    <PreviewLinkDialog
      {...surface}
      body={t(m.body)}
      noAddress={t(m.noAddress)}
      createLink={(input) => callOperation(client, pagePreviewToken, { id: page.id, ...input })}
      revokeLinks={() => callOperation(client, pageRotatePreviewSecret, { id: page.id })}
    />
  );
}

/** Makes, copies and revokes a preview link for a channel and a time; pages and layouts (F27.9) use it. */
export function PreviewLinkDialog({
  channels,
  canRevoke,
  open,
  onOpenChange,
  body,
  noAddress,
  createLink,
  revokeLinks,
}: SurfaceProps & {
  body: string;
  /** Shown when the draft has no address to open. */
  noAddress: string;
  createLink: (input: { ttl_s: number; channel_id?: string }) => Promise<Link>;
  revokeLinks: () => Promise<unknown>;
}) {
  const t = useT();
  const format = useFormat();
  const toast = useToast();
  const [channelId, setChannelId] = useState(channels[0]?.id ?? '');
  const [hours, setHours] = useState<string>('1');
  const [link, setLink] = useState<Link | null>(null);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setFailed(false);
    try {
      await action();
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const create = () =>
    run(async () => {
      setLink(
        await createLink({
          ttl_s: Number(hours) * 3600,
          ...(channelId === '' ? {} : { channel_id: channelId }),
        }),
      );
    });
  const revoke = () =>
    run(async () => {
      await revokeLinks();
      setLink(null);
      toast.show({ message: t(m.revoked) });
    });
  const url = link?.preview_url ?? null;

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={t(m.title)}
      description={body}
      footerStart={
        canRevoke ? (
          <Button disabled={busy} onClick={() => void revoke()}>
            {t(m.revoke)}
          </Button>
        ) : undefined
      }
      footer={
        <Button variant="primary" disabled={busy} onClick={() => void create()}>
          {t(m.create)}
        </Button>
      }
    >
      <div className="flex flex-col gap-4">
        {channels.length > 1 ? (
          <Field id="preview-channel" label={t(m.channel)}>
            <Select
              id="preview-channel"
              value={channelId}
              onValueChange={(next) => {
                setChannelId(next);
                setLink(null);
              }}
              options={channels.map((channel) => ({ value: channel.id, label: channel.name }))}
            />
          </Field>
        ) : null}
        <Field id="preview-hours" label={t(m.validity)}>
          <Select
            id="preview-hours"
            value={hours}
            onValueChange={(next) => {
              setHours(next);
              setLink(null);
            }}
            options={HOURS.map((count) => ({
              value: String(count),
              label: t(m.hours, { count }),
            }))}
          />
        </Field>
        {failed ? (
          <p role="alert" className="text-bad-fg text-sm">
            {t(m.failed)}
          </p>
        ) : null}
        {link !== null && url === null ? (
          <p role="status" className="text-muted-fg text-sm">
            {noAddress}
          </p>
        ) : null}
        {link !== null && url !== null ? (
          <>
            <Field
              id="preview-link"
              label={t(m.link)}
              hint={t(m.expires, { time: format.dateTime(link.expires_at) })}
            >
              <Input id="preview-link" className="num" readOnly value={url} />
            </Field>
            <div className="flex gap-2">
              <Button
                onClick={() => {
                  void navigator.clipboard.writeText(url).then(() => {
                    toast.show({ message: t(m.copied) });
                  });
                }}
              >
                {t(m.copy)}
              </Button>
              <a
                href={url}
                target="_blank"
                rel="noreferrer"
                className="self-center text-sm underline underline-offset-2"
              >
                {t(m.open)}
              </a>
            </div>
          </>
        ) : null}
      </div>
    </Dialog>
  );
}
