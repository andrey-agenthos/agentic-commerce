import { ApiRequestError, callOperation, type ApiClientOptions } from '@commerce/api-client';
import {
  relationRuleActivate,
  relationRuleCreate,
  relationRuleDelete,
  relationRulePause,
  relationRuleRun,
  type RelationRule,
} from '@commerce/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Checkbox, ConfirmDialog, Dialog, useToast } from '../../../shared/ui';
import { duplicateBody } from '../lib/rule-form';
import { ruleMessages as m } from '../lib/rule-messages';

export type BulkAction = 'activate' | 'pause' | 'run' | 'delete';
type RuleRef = Pick<RelationRule, 'id' | 'name'>;
/** What a dialog is about: one rule, or several under one name ("3 rules"). */
type Subject = { name: string; count?: number };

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
  /** The calls of a list action. */
  const call = {
    activate: (rule: RuleRef) => callOperation(client, relationRuleActivate, { id: rule.id }),
    pause: (rule: RuleRef, removeEdges = false) =>
      callOperation(client, relationRulePause, {
        id: rule.id,
        ...(removeEdges ? { remove_edges: true } : {}),
      }),
    run: (rule: RuleRef) =>
      callOperation(client, relationRuleRun, { id: rule.id, scope: { full: true } }),
    delete: (rule: RuleRef, keepEdges = false) =>
      callOperation(client, relationRuleDelete, {
        id: rule.id,
        ...(keepEdges ? { keep_edges_as_manual: true } : {}),
      }),
  };
  return {
    activate: (rule: RuleRef) =>
      run(
        () => call.activate(rule),
        () => t(m.action.activated),
      ),
    pause: (rule: RuleRef, removeEdges: boolean) =>
      run(
        () => call.pause(rule, removeEdges),
        (result) => t(m.action.paused, { count: result.removed_edges }),
      ),
    runNow: (rule: RuleRef) =>
      run(
        () => call.run(rule),
        () => t(m.action.queued),
      ),
    remove: (rule: RuleRef, keepEdges: boolean) =>
      run(
        () => call.delete(rule, keepEdges),
        (result) => t(m.action.deleted, { count: result.removed_edges }),
      ),
    /** Saves a copy as a draft; its id, or undefined when that failed. */
    duplicate: async (rule: RelationRule) => {
      let id: string | undefined;
      await run(
        () =>
          callOperation(
            client,
            relationRuleCreate,
            duplicateBody(rule, t(m.action.copyName, { name: rule.name })),
          ),
        (created) => {
          id = created.id;
          return t(m.action.duplicated);
        },
      );
      return id;
    },
    /** One action on several rules, one after another; the ones that fail do not stop the rest. */
    bulk: async (action: BulkAction, rules: readonly RuleRef[], option = false) => {
      let done = 0;
      let error: string | undefined;
      for (const rule of rules) {
        try {
          await call[action](rule, option);
          done += 1;
        } catch (reason) {
          error ??= messageOf(reason) ?? t(m.failed);
        }
      }
      const result = { action: t(m.action[action]), done, total: rules.length };
      show({
        message:
          error === undefined
            ? t(m.bulk.done, result)
            : t(m.bulk.doneWithError, { ...result, error }),
      });
      await queryClient.invalidateQueries();
    },
  };
}

/** Activation confirmation; with a preview at hand it states the estimated edges (§12.4). */
export function ActivateDialog({
  rule,
  estimatedEdges,
  onClose,
  onConfirm,
}: {
  rule: Subject;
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
          ? t(m.activate.body, { count: rule.count ?? 1 })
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
  rule: Subject;
  onClose: () => void;
  onConfirm: (removeEdges: boolean) => void;
}) {
  const t = useT();
  const count = rule.count ?? 1;
  const [removeEdges, setRemoveEdges] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.pause.title, { name: rule.name })}
      description={t(m.pause.body, { count })}
      footer={
        <Button
          variant={removeEdges ? 'danger' : 'primary'}
          onClick={() => {
            onConfirm(removeEdges);
          }}
        >
          {t(m.pause.confirm, { count })}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={removeEdges} onCheckedChange={setRemoveEdges} />
        {t(m.pause.removeEdges, { count })}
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
  rule: Subject;
  onClose: () => void;
  onConfirm: (keepEdges: boolean) => void;
}) {
  const t = useT();
  const count = rule.count ?? 1;
  const [keepEdges, setKeepEdges] = useState(false);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={t(m.remove.title, { name: rule.name })}
      description={t(m.remove.body, { count })}
      footer={
        <Button
          variant="danger"
          onClick={() => {
            onConfirm(keepEdges);
          }}
        >
          {t(m.remove.confirm, { count })}
        </Button>
      }
    >
      <label className="flex items-center gap-2 text-sm">
        <Checkbox checked={keepEdges} onCheckedChange={setKeepEdges} />
        {t(m.remove.keepEdges, { count })}
      </label>
    </Dialog>
  );
}
