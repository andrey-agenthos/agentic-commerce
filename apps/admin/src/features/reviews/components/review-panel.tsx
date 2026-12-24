import { callOperation } from '@commerce/api-client';
import {
  reviewDelete,
  reviewModerate,
  reviewReplyDelete,
  reviewReplyUpsert,
  reviewUpdate,
  type Review,
} from '@commerce/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  ErrorPanel,
  StatusBadge,
  Switch,
  Textarea,
  useToast,
  type StatusTone,
} from '../../../shared/ui';
import { reviewQuery, reviewSettingsQuery } from '../api/queries';
import { explainModeration } from '../lib/explain';
import { reviewsMessages as m } from '../lib/messages';
import { problemMessage } from '../lib/problem';
import { RejectDialog, type Rejection } from './reject-dialog';
import { ResourceHistory } from '../../audit-log';
import { ReviewProduct, useOrgSlug, useStoreBase, useThumbnails } from './review-product';

export type ReviewPermissions = {
  moderate: boolean;
  write: boolean;
  delete: boolean;
};

export const STATUS_TONE: Record<Review['status'], StatusTone> = {
  pending: 'warn',
  published: 'ok',
  rejected: 'bad',
};

type ModerateAction = 'approve' | 'reject' | 'unpublish' | 'reopen';

/**
 * The review panel of §12.6 (also opened from All reviews and Reports): product, author, rating,
 * text, badges, the auto-moderation explanation, reports, reply and the moderation actions.
 */
export function ReviewPanel({
  environmentId,
  reviewId,
  permissions,
  onModerated,
  onSkip,
}: {
  environmentId: string;
  reviewId: string;
  permissions: ReviewPermissions;
  /** After approve / reject / delete: the queue moves to the next review. */
  onModerated?: () => void;
  onSkip?: () => void;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const router = useRouter();
  const queryClient = useQueryClient();
  const { api } = router.options.context;
  const client = { ...api, environmentId };
  const review = useQuery(reviewQuery(api, environmentId, reviewId));
  const settings = useQuery(reviewSettingsQuery(api, environmentId));
  const [rejecting, setRejecting] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const base = useStoreBase();
  const orgSlug = useOrgSlug();
  const [historyOpen, setHistoryOpen] = useState(false);
  const thumbnails = useThumbnails(environmentId, review.data ? [review.data] : []);

  if (review.isPending) return null;
  if (review.isError) {
    return (
      <ErrorPanel
        error={review.error}
        onRetry={() => {
          void review.refetch();
        }}
      />
    );
  }
  const data = review.data;
  if (data === null) return <p className="text-muted-fg text-sm">{t(m.panel.notFound)}</p>;

  const run = async (
    action: () => Promise<unknown>,
    done: Parameters<typeof t>[0],
    next: boolean,
  ) => {
    try {
      await action();
      show({ message: t(done) });
      await queryClient.invalidateQueries();
      if (next) onModerated?.();
    } catch (error) {
      show({ message: problemMessage(error) ?? t(m.failed) });
    }
  };
  const moderate = (action: ModerateAction, rejection?: Rejection) => {
    void run(
      () =>
        callOperation(client, reviewModerate, {
          id: data.id,
          action,
          ...(rejection === undefined
            ? {}
            : {
                reason: rejection.reason,
                note: rejection.note,
                notify_author: rejection.notify,
              }),
        }),
      action === 'approve'
        ? m.action.approved
        : action === 'reject'
          ? m.action.rejected
          : m.action.changed,
      action === 'approve' || action === 'reject',
    );
  };

  const explanation = explainModeration(
    data,
    settings.data?.auto_publish_rules.publish_if.conditions ?? [],
    t,
  );
  const decision = data.auto_moderation['decision'];

  return (
    <article className="flex flex-col gap-4" aria-label={data.title ?? data.author_name}>
      <header className="flex flex-col gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge tone={STATUS_TONE[data.status]}>{t(m.status[data.status])}</StatusBadge>
          <span className="num text-sm font-semibold">
            {t(m.panel.rating, { rating: data.rating })}
          </span>
          {data.is_verified_purchase ? (
            <StatusBadge tone="info">{t(m.panel.verified)}</StatusBadge>
          ) : null}
          {data.order === null ? null : (
            <a
              href={`${base}/orders/${data.order.id}`}
              className="num text-xs underline-offset-2 hover:underline"
            >
              {t(m.panel.order, { number: data.order.number })}
            </a>
          )}
          {data.customer_id === null ? (
            <StatusBadge tone="neutral">{t(m.panel.guest)}</StatusBadge>
          ) : null}
          {data.is_incentivized ? (
            <StatusBadge tone="neutral">{t(m.panel.incentivized)}</StatusBadge>
          ) : null}
          {data.is_featured ? <StatusBadge tone="info">{t(m.panel.featured)}</StatusBadge> : null}
        </div>
        <ReviewProduct review={data} thumbnails={thumbnails} />
      </header>

      <section className="flex flex-col gap-1 text-sm">
        <h3 className="text-muted-fg text-xs">{t(m.panel.author)}</h3>
        <p>
          {data.author_email === null
            ? data.author_name
            : t(m.panel.authorEmail, { name: data.author_name, email: data.author_email })}
        </p>
        {data.customer_id === null ? null : (
          <a
            href={`${base}/customers/${data.customer_id}`}
            className="text-muted-fg num text-xs underline-offset-2 hover:underline"
          >
            {t(m.panel.customer, { id: data.customer_id })}
          </a>
        )}
        <p className="text-muted-fg text-xs" data-testid="review-author-stats">
          {t(m.panel.authorStats, data.author_stats)}
        </p>
        <p className="text-muted-fg text-xs">
          {t(m.panel.meta, {
            date: format.dateTime(data.created_at),
            locale: data.locale,
            source: data.source,
          })}
        </p>
      </section>

      <section className="flex flex-col gap-1">
        {data.title === null ? null : <h2 className="text-base font-semibold">{data.title}</h2>}
        <p className="text-sm whitespace-pre-line">{data.body ?? t(m.panel.noBody)}</p>
        {data.media.length === 0 ? null : (
          <p className="text-muted-fg text-xs">{t(m.panel.media, { count: data.media.length })}</p>
        )}
      </section>

      <section
        className="border-border flex flex-col gap-1 rounded border p-3 text-sm"
        data-testid="review-explanation"
      >
        <h3 className="text-xs font-semibold">{t(m.explain.title)}</h3>
        {typeof decision === 'string' && decision in m.status ? (
          <p className="text-muted-fg text-xs">
            {t(m.explain.decision, { decision: t(m.status[decision as Review['status']]) })}
          </p>
        ) : null}
        {data.moderation_reason === null ? null : (
          <p>{t(m.explain.heldBecause, { reason: t(m.reason[data.moderation_reason]) })}</p>
        )}
        {explanation.length === 0 && data.moderation_reason === null ? (
          <p className="text-muted-fg">{t(m.explain.none)}</p>
        ) : (
          <ul className="list-disc pl-5">
            {explanation.map((line, index) => (
              // The lines have no identity of their own; their order is fixed by the pipeline.
              // eslint-disable-next-line react/no-array-index-key -- FE-21: static list rebuilt from one record
              <li key={index}>{t(line.message, line.params)}</li>
            ))}
          </ul>
        )}
        {data.moderation_note === null ? null : (
          <p className="text-muted-fg text-xs">{t(m.panel.note, { note: data.moderation_note })}</p>
        )}
      </section>

      <section className="flex flex-col gap-1 text-sm">
        <h3 className="text-xs font-semibold">{t(m.panel.reports)}</h3>
        {data.reports.length === 0 ? (
          <p className="text-muted-fg">{t(m.panel.noReports)}</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {data.reports.map((report) => (
              <li key={report.id} className="flex flex-wrap items-center gap-2">
                <span>
                  {t(m.panel.reportLine, {
                    reason: t(m.reportReason[report.reason]),
                    date: format.dateTime(report.created_at),
                  })}
                </span>
                <StatusBadge tone={report.status === 'open' ? 'warn' : 'neutral'}>
                  {t(m.reportStatus[report.status])}
                </StatusBadge>
                {report.comment === null ? null : (
                  <p className="text-muted-fg text-xs">{report.comment}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      {permissions.moderate ? (
        <div className="flex flex-wrap gap-2">
          {data.status === 'published' ? null : (
            <Button
              variant="primary"
              data-shortcut="approve"
              aria-keyshortcuts="A"
              onClick={() => {
                moderate('approve');
              }}
            >
              {t(m.action.approve)}
            </Button>
          )}
          {data.status === 'rejected' ? null : (
            <Button
              variant="danger-outline"
              data-shortcut="reject"
              aria-keyshortcuts="R"
              onClick={() => {
                setRejecting(true);
              }}
            >
              {t(m.action.reject)}
            </Button>
          )}
          {data.status === 'published' ? (
            <Button
              onClick={() => {
                moderate('unpublish');
              }}
            >
              {t(m.action.unpublish)}
            </Button>
          ) : null}
          {data.status === 'rejected' ? (
            <Button
              onClick={() => {
                moderate('reopen');
              }}
            >
              {t(m.action.reopen)}
            </Button>
          ) : null}
          {onSkip ? (
            <Button variant="ghost" data-shortcut="skip" aria-keyshortcuts="S" onClick={onSkip}>
              {t(m.action.skip)}
            </Button>
          ) : null}
        </div>
      ) : null}
      {permissions.write || permissions.delete ? (
        <div className="flex flex-wrap gap-2">
          {permissions.write ? (
            <Button
              data-shortcut="feature"
              aria-keyshortcuts="F"
              onClick={() => {
                void run(
                  () =>
                    callOperation(client, reviewUpdate, {
                      id: data.id,
                      is_featured: !data.is_featured,
                      expected_version: data.version,
                    }),
                  m.action.changed,
                  false,
                );
              }}
            >
              {t(data.is_featured ? m.action.unfeature : m.action.feature)}
            </Button>
          ) : null}
          {permissions.delete ? (
            <Button
              variant="ghost"
              onClick={() => {
                setDeleting(true);
              }}
            >
              {t(m.action.delete)}
            </Button>
          ) : null}
        </div>
      ) : null}

      <ReplyEditor
        key={`${data.id}:${data.reply?.body ?? ''}`}
        review={data}
        canWrite={permissions.write}
        onSave={(body, isPublic) =>
          run(
            () =>
              callOperation(client, reviewReplyUpsert, {
                review_id: data.id,
                body,
                is_public: isPublic,
              }),
            m.reply.saved,
            false,
          )
        }
        onRemove={() =>
          run(
            () => callOperation(client, reviewReplyDelete, { review_id: data.id }),
            m.reply.removed,
            false,
          )
        }
      />

      <section className="flex flex-col gap-2 text-sm">
        <Button
          variant="ghost"
          className="self-start"
          aria-expanded={historyOpen}
          onClick={() => {
            setHistoryOpen(!historyOpen);
          }}
        >
          {t(historyOpen ? m.panel.hideHistory : m.panel.showHistory)}
        </Button>
        {historyOpen ? (
          <ResourceHistory
            organization={orgSlug}
            environmentId={environmentId}
            resourceType="product_review"
            resourceId={data.id}
          />
        ) : null}
      </section>

      {rejecting ? (
        <RejectDialog
          onClose={() => {
            setRejecting(false);
          }}
          onSubmit={(rejection) => {
            setRejecting(false);
            moderate('reject', rejection);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.action.deleteTitle)}
        body={t(m.action.deleteBody)}
        confirmLabel={t(m.action.delete)}
        destructive
        onConfirm={() => {
          void run(
            () => callOperation(client, reviewDelete, { id: data.id }),
            m.action.deleted,
            true,
          );
        }}
      />
    </article>
  );
}

function ReplyEditor({
  review,
  canWrite,
  onSave,
  onRemove,
}: {
  review: Review;
  canWrite: boolean;
  onSave: (body: string, isPublic: boolean) => Promise<void>;
  onRemove: () => Promise<void>;
}) {
  const t = useT();
  const [body, setBody] = useState(review.reply?.body ?? '');
  const [isPublic, setIsPublic] = useState(review.reply?.is_public ?? true);

  if (!canWrite) {
    return review.reply === null ? null : (
      <section className="flex flex-col gap-1 text-sm">
        <h3 className="text-xs font-semibold">{t(m.panel.reply)}</h3>
        <p className="whitespace-pre-line">{review.reply.body}</p>
        {review.reply.is_public ? null : (
          <p className="text-muted-fg text-xs">{t(m.reply.hidden)}</p>
        )}
      </section>
    );
  }
  return (
    <section className="flex flex-col gap-2 text-sm">
      <h3 className="text-xs font-semibold">
        {t(review.reply === null ? m.reply.title : m.reply.edit)}
      </h3>
      <label className="flex flex-col gap-1">
        <span className="sr-only">{t(m.reply.body)}</span>
        <Textarea
          aria-label={t(m.reply.body)}
          data-shortcut="reply"
          aria-keyshortcuts="P"
          rows={3}
          maxLength={3000}
          value={body}
          onChange={(event) => {
            setBody(event.target.value);
          }}
        />
      </label>
      <label className="flex items-center gap-2">
        <Switch checked={isPublic} onCheckedChange={setIsPublic} aria-label={t(m.reply.public)} />
        {t(m.reply.public)}
      </label>
      <div className="flex gap-2">
        <Button
          disabled={body.trim() === ''}
          onClick={() => {
            void onSave(body.trim(), isPublic);
          }}
        >
          {t(m.reply.save)}
        </Button>
        {review.reply === null ? null : (
          <Button
            variant="ghost"
            onClick={() => {
              void onRemove();
            }}
          >
            {t(m.reply.remove)}
          </Button>
        )}
      </div>
    </section>
  );
}
