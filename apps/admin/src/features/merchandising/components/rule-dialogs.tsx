import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  relationRuleActivate,
  relationRuleDelete,
  relationRulePause,
  relationRuleRun,
  type RelationRule,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, ConfirmDialog, Dialog, useToast } from '../../../shared/ui';
import { ruleMessages as m } from '../lib/rule-messages';

export type RuleAction = 'activate' | 'pause' | 'delete';
type RuleRef = Pick<RelationRule, 'id' | 'name'>;

export function messageOf(error: unknown): string | undefined {
  return error instanceof ApiRequestError ? error.body?.errors[0]?.message : undefined;
}

/**
 * The rule lifecycle calls with their toasts; every call refreshes the rules and jobs. Errors
 * show the API's message (for example `PLAN_LIMIT_EXCEEDED` at the 201st active rule).
 */
export function useRuleActions(client: ApiClientOptions & { environmentId: string }) {
  const t = useT();
  const queryClient = useQueryClient();
  const { show } = useToast();
  const run = async <T,>(call: () => Promise<T>, done: (result: T) => string) => {
    try {
      const result = await call();
      show({ message: done(result) });
      await queryClient.invalidateQueries();
      return true;
    } catch (error) {
      show({ message: messageOf(error) ?? t(m.failed) });
      await queryClient.invalidateQueries();
      return false;
    }
  };
  return {
    activate: (rule: RuleRef) =>
      run(
        () => callOperation(client, relationRuleActivate, { id: rule.id }),
        () => t(m.action.activated),
      ),
    pause: (rule: RuleRef, removeEdges: boolean) =>
      run(
        () =>
          callOperation(client, relationRulePause, {
            id: rule.id,
            ...(removeEdges ? { remove_edges: true } : {}),
          }),
        (result) => t(m.action.paused, { count: result.removed_edges }),
      ),
    runNow: (rule: RuleRef) =>
      run(
        () => callOperation(client, relationRuleRun, { id: rule.id, scope: { full: true } }),
        () => t(m.action.queued),
      ),
    remove: (rule: RuleRef, keepEdges: boolean) =>
      run(
        () =>
          callOperation(client, relationRuleDelete, {
            id: rule.id,
            ...(keepEdges ? { keep_edges_as_manual: true } : {}),
          }),
        (result) => t(m.action.deleted, { count: result.removed_edges }),
      ),
  };
}

/** Activation confirmation; with a preview at hand it states the estimated edges (§12.4). */
export function ActivateDialog({
  rule,
  estimatedEdges,
  onClose,
  onConfirm,
}: {
  rule: RuleRef;
  estimatedEdges?: number | undefined;
  onClose: () => void;
  onConfirm: () => void;
}) {
  const t = useT();
  return (
    <ConfirmDialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.activate.title, { name: rule.name })}
      body={
        estimatedEdges === undefined
          ? t(m.activate.body)
          : t(m.activate.bodyEstimate, { count: estimatedEdges })
      }
      confirmLabel={t(m.activate.confirm)}
      onConfirm={onConfirm}
    />
  );
}

/** Pause with the choice to remove the rule's edges (`relation_rule.pause` `remove_edges`). */
export function PauseDialog({
  rule,
  onClose,
  onConfirm,
}: {
  rule: RuleRef;
  onClose: () => void;
  onConfirm: (removeEdges: boolean) => void;
}) {
  const t = useT();
  const [removeEdges, setRemoveEdges] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.pause.title, { name: rule.name })}
      description={t(m.pause.body)}
      footer={
        <Button
          variant={removeEdges ? 'danger' : 'primary'}
          onClick={() => {
            onConfirm(removeEdges);
          }}
        >
          {t(m.pause.confirm)}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={removeEdges} onCheckedChange={setRemoveEdges} />
        {t(m.pause.removeEdges)}
      </label>
      <p className="text-muted-fg mt-1 text-xs">{t(m.pause.removeHint)}</p>
    </Dialog>
  );
}

/** Delete confirmation with the choice to keep the edges as manual ones. */
export function DeleteDialog({
  rule,
  onClose,
  onConfirm,
}: {
  rule: RuleRef;
  onClose: () => void;
  onConfirm: (keepEdges: boolean) => void;
}) {
  const t = useT();
  const [keepEdges, setKeepEdges] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.remove.title, { name: rule.name })}
      description={t(m.remove.body)}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onConfirm(keepEdges);
          }}
        >
          {t(m.remove.confirm)}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={keepEdges} onCheckedChange={setKeepEdges} />
        {t(m.remove.keepEdges)}
      </label>
    </Dialog>
  );
}
