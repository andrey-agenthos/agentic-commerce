import { callOperation, ApiRequestError, type ApiClientOptions } from '@commerce/api-client';
import {
  productActivate,
  productArchive,
  productDelete,
  productUnarchive,
  type Product,
} from '@commerce/contracts';
import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import { DetailHeader } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  Popover,
  StatusBadge,
  useFailureToast,
} from '../../../../shared/ui';
import { editorMessages as m } from '../../lib/editor-messages';
import { productMessages } from '../../lib/messages';
import { readinessIssues, type ReadinessIssue } from '../../lib/readiness';
import { ChangeTypeDialog } from './change-type-dialog';
import { DuplicateDialog } from './duplicate-dialog';

type ProductHeaderProps = {
  client: ApiClientOptions;
  product: Product;
  base: string;
  channelName: (id: string) => string;
  canWrite: boolean;
  canPublish: boolean;
  canDelete: boolean;
  /** `inventory:adjust`: a duplicate may copy the stock locations. */
  canAdjustStock: boolean;
  onChanged: (product: Product) => void;
  onOpen: (href: string) => void;
  onHistory: () => void;
};

const STATUS_TONE = { draft: 'neutral', active: 'ok', archived: 'warn' } as const;

function issueText(
  t: ReturnType<typeof useT>,
  issue: ReadinessIssue,
  channelName: (id: string) => string,
) {
  switch (issue.kind) {
    case 'required_attributes':
      return t(m.readiness.requiredAttributes, { count: issue.count });
    case 'no_media':
      return t(m.readiness.noMedia);
    case 'no_channel':
      return t(m.readiness.noChannel);
    case 'no_price':
      return t(m.readiness.noPrice, { channel: channelName(issue.channel) });
  }
}

/** Title, status pill, lifecycle actions, the readiness indicator and the overflow menu (§12.3). */
export function ProductHeader({
  client,
  product,
  base,
  channelName,
  canWrite,
  canPublish,
  canDelete,
  canAdjustStock,
  onChanged,
  onOpen,
  onHistory,
}: ProductHeaderProps) {
  const t = useT();
  const [duplicating, setDuplicating] = useState(false);
  const [changingType, setChangingType] = useState(false);
  const [reverted, setReverted] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [menu, setMenu] = useState(false);
  const issues = readinessIssues(product);
  const lifecycle = useMutation({
    mutationFn: (action: 'activate' | 'archive' | 'unarchive') => {
      const input = { id: product.id };
      if (action === 'activate') return callOperation(client, productActivate, input);
      if (action === 'archive') return callOperation(client, productArchive, input);
      return callOperation(client, productUnarchive, input);
    },
    onSuccess: (next) => {
      onChanged(next);
    },
  });
  const failed = useFailureToast();
  const trash = useMutation({
    mutationFn: () => callOperation(client, productDelete, { id: product.id }),
    onSuccess: () => {
      onOpen(`${base}/products`);
    },
    onError: failed,
  });
  const blockers =
    lifecycle.error instanceof ApiRequestError
      ? (lifecycle.error.body?.errors ?? []).map((item) => item.message).filter(Boolean)
      : [];
  return (
    <>
      <DetailHeader
        breadcrumbs={[{ label: t(m.back), href: `${base}/products` }, { label: product.name }]}
        title={product.name}
        id={product.id}
        externalReference={product.external_reference}
        onOpen={onOpen}
        onHistory={onHistory}
        pills={
          <>
            <StatusBadge tone={STATUS_TONE[product.status]}>
              {t(productMessages.status[product.status])}
            </StatusBadge>
            <Popover
              trigger={
                <button
                  type="button"
                  className={
                    issues.length === 0
                      ? 'text-ok-fg text-xs underline'
                      : 'text-warn-fg text-xs underline'
                  }
                >
                  {issues.length === 0
                    ? t(m.readiness.ready)
                    : t(m.readiness.issues, { count: issues.length })}
                </button>
              }
            >
              <ul className="list-disc pl-5 text-sm">
                {issues.length === 0 ? <li>{t(m.readiness.ready)}</li> : null}
                {issues.map((issue) => (
                  <li key={`${issue.kind}:${'channel' in issue ? issue.channel : ''}`}>
                    {issueText(t, issue, channelName)}
                  </li>
                ))}
              </ul>
            </Popover>
          </>
        }
        actions={
          canWrite ? (
            <>
              {product.status === 'draft' && canPublish ? (
                <Button
                  type="button"
                  variant="primary"
                  disabled={lifecycle.isPending}
                  onClick={() => {
                    lifecycle.mutate('activate');
                  }}
                >
                  {t(m.actions.activate)}
                </Button>
              ) : null}
              {product.status === 'archived' ? (
                <Button
                  type="button"
                  disabled={lifecycle.isPending}
                  onClick={() => {
                    lifecycle.mutate('unarchive');
                  }}
                >
                  {t(m.actions.unarchive)}
                </Button>
              ) : null}
              <Popover
                open={menu}
                onOpenChange={setMenu}
                align="end"
                trigger={
                  <Button type="button" aria-label={t(m.actions.more)}>
                    {t(m.actions.moreShort)}
                  </Button>
                }
              >
                <div className="flex flex-col items-stretch gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setMenu(false);
                      setDuplicating(true);
                    }}
                  >
                    {t(m.actions.duplicate)}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setMenu(false);
                      setChangingType(true);
                    }}
                  >
                    {t(m.actions.changeType)}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => {
                      setMenu(false);
                      void navigator.clipboard.writeText(product.id);
                    }}
                  >
                    {t(m.actions.copyId)}
                  </Button>
                  {product.status !== 'archived' && canPublish ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setMenu(false);
                        lifecycle.mutate('archive');
                      }}
                    >
                      {t(m.actions.archive)}
                    </Button>
                  ) : null}
                  {canDelete ? (
                    <Button
                      type="button"
                      variant="ghost"
                      onClick={() => {
                        setMenu(false);
                        setDeleting(true);
                      }}
                    >
                      {t(m.actions.delete)}
                    </Button>
                  ) : null}
                </div>
              </Popover>
            </>
          ) : null
        }
      />
      {lifecycle.isError ? (
        <div role="alert" className="bg-bad-bg text-bad-fg rounded px-3 py-2 text-sm">
          <p className="font-medium">
            {product.status === 'draft'
              ? t(m.actions.cannotActivate)
              : t(m.actions.lifecycleFailed)}
          </p>
          {blockers.length > 0 ? (
            <ul className="list-disc pl-5">
              {blockers.map((message) => (
                <li key={message}>{message}</li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
      {duplicating ? (
        <DuplicateDialog
          client={client}
          productId={product.id}
          productName={product.name}
          canAdjustStock={canAdjustStock}
          onClose={() => {
            setDuplicating(false);
          }}
          onDuplicated={(id) => {
            setDuplicating(false);
            onOpen(id === null ? `${base}/products` : `${base}/products/${id}`);
          }}
        />
      ) : null}
      {changingType ? (
        <ChangeTypeDialog
          client={client}
          product={product}
          onClose={() => {
            setChangingType(false);
          }}
          onChanged={(next, revertedToDraft) => {
            setChangingType(false);
            setReverted(revertedToDraft);
            onChanged(next);
          }}
        />
      ) : null}
      {reverted ? (
        <p role="status" className="bg-warn-bg text-warn-fg rounded px-3 py-2 text-sm">
          {t(m.changeType.revertedToDraft)}
        </p>
      ) : null}
      <ConfirmDialog
        open={deleting}
        onOpenChange={setDeleting}
        title={t(m.deleteConfirm.title)}
        body={t(m.deleteConfirm.body)}
        confirmLabel={t(m.actions.delete)}
        destructive
        onConfirm={() => {
          trash.mutate();
        }}
      />
    </>
  );
}
