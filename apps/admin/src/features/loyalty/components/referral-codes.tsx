import { callOperation } from '@commerce/api-client';
import {
  referralCodeDisable,
  referralCodeRegenerate,
  type ReferralCode,
} from '@commerce/contracts';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from '@tanstack/react-router';
import { useState } from 'react';
import { useFormat, useT } from '../../../shared/i18n';
import { Button, ConfirmDialog, Input, StatusBadge, useToast } from '../../../shared/ui';
import { referralCodesQuery } from '../api/queries';
import { loyaltyMessages } from '../lib/messages';
import { problemOf } from '../lib/problem';
import { personLabel, VanityCodeDialog } from './referral-dialogs';

const m = loyaltyMessages;

/** §12.9 Codes: search, a new random code, a readable code, and turning a code off. */
export function ReferralCodes({
  environmentId,
  canWrite,
  canReview,
}: {
  environmentId: string;
  canWrite: boolean;
  canReview: boolean;
}) {
  const t = useT();
  const format = useFormat();
  const { show } = useToast();
  const queryClient = useQueryClient();
  const { api } = useRouter().options.context;
  const client = { ...api, environmentId };
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [vanityFor, setVanityFor] = useState<ReferralCode | 'ask' | null>(null);
  const [ending, setEnding] = useState<{ code: ReferralCode; replace: boolean } | null>(null);
  const codes = useInfiniteQuery(referralCodesQuery(api, environmentId, search));
  const rows = codes.data?.pages.flatMap((page) => page.items) ?? [];
  const c = m.referrals.codes;

  const end = async ({ code, replace }: { code: ReferralCode; replace: boolean }) => {
    try {
      if (replace) {
        const next = await callOperation(client, referralCodeRegenerate, {
          customer_id: code.customer_id,
        });
        show({ message: t(c.regenerated, { code: next.code }) });
      } else {
        await callOperation(client, referralCodeDisable, { id: code.id });
        show({ message: t(c.disabledDone, { code: code.code }) });
      }
      await queryClient.invalidateQueries();
    } catch (error) {
      show({ message: problemOf(error).message ?? t(m.failed) });
    }
  };

  return (
    <section className="flex flex-col gap-3" data-testid="loyalty-referral-codes">
      <div className="flex items-end justify-between gap-3">
        <form
          className="w-56"
          onSubmit={(event) => {
            event.preventDefault();
            setSearch(text.trim());
          }}
        >
          <Input
            type="search"
            aria-label={t(c.search)}
            placeholder={t(c.search)}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              if (event.target.value === '') setSearch('');
            }}
          />
        </form>
        {canWrite ? (
          <Button
            onClick={() => {
              setVanityFor('ask');
            }}
          >
            {t(c.vanity)}
          </Button>
        ) : null}
      </div>
      {codes.isPending ? null : rows.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(c.empty)}</p>
      ) : (
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-fg text-left">
              <th className="py-1 font-normal">{t(m.referrals.column.code)}</th>
              <th className="py-1 font-normal">{t(m.referrals.column.referrer)}</th>
              <th className="py-1 text-right font-normal">{t(c.clicks)}</th>
              <th className="py-1 text-right font-normal">{t(c.signups)}</th>
              <th className="py-1 text-right font-normal">{t(c.qualified)}</th>
              <th className="py-1 text-right font-normal">{t(c.rewarded)}</th>
              <th className="py-1 pl-4 font-normal">{t(m.referrals.column.status)}</th>
              <th className="py-1 font-normal" />
            </tr>
          </thead>
          <tbody>
            {rows.map((code) => (
              <tr key={code.id} className="border-border border-t">
                <td className="py-1.5 font-mono">
                  {code.code}
                  {code.is_vanity ? (
                    <span className="text-muted-fg ml-2 font-sans text-xs">{t(c.readable)}</span>
                  ) : null}
                </td>
                <td className="py-1.5">{personLabel(code.customer, code.customer_id)}</td>
                <td className="num py-1.5 text-right">{format.number(code.click_count)}</td>
                <td className="num py-1.5 text-right">{format.number(code.signup_count)}</td>
                <td className="num py-1.5 text-right">{format.number(code.qualified_count)}</td>
                <td className="num py-1.5 text-right">{format.number(code.rewarded_count)}</td>
                <td className="py-1.5 pl-4">
                  <StatusBadge tone={code.status === 'active' ? 'ok' : 'neutral'}>
                    {t(c.status[code.status])}
                  </StatusBadge>
                </td>
                <td className="flex justify-end gap-1 py-1.5">
                  {canWrite && code.status === 'active' && !code.is_vanity ? (
                    <>
                      <Button
                        onClick={() => {
                          setVanityFor(code);
                        }}
                      >
                        {t(c.vanity)}
                      </Button>
                      <Button
                        onClick={() => {
                          setEnding({ code, replace: true });
                        }}
                      >
                        {t(c.regenerate)}
                      </Button>
                    </>
                  ) : null}
                  {canReview && code.status === 'active' ? (
                    <Button
                      onClick={() => {
                        setEnding({ code, replace: false });
                      }}
                    >
                      {t(c.disable)}
                    </Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {codes.hasNextPage ? (
        <div>
          <Button
            disabled={codes.isFetchingNextPage}
            onClick={() => {
              void codes.fetchNextPage();
            }}
          >
            {t(m.referrals.more)}
          </Button>
        </div>
      ) : null}
      {vanityFor === null ? null : (
        <VanityCodeDialog
          environmentId={environmentId}
          customer={
            vanityFor === 'ask'
              ? null
              : {
                  id: vanityFor.customer_id,
                  label: personLabel(vanityFor.customer, vanityFor.customer_id),
                }
          }
          onClose={() => {
            setVanityFor(null);
          }}
        />
      )}
      <ConfirmDialog
        open={ending !== null}
        onOpenChange={(open) => {
          if (!open) setEnding(null);
        }}
        title={t(ending?.replace ? c.regenerateTitle : c.disableTitle, {
          code: ending?.code.code ?? '',
        })}
        body={t(c.endBody)}
        confirmLabel={t(ending?.replace ? c.regenerate : c.disable)}
        destructive={ending?.replace !== true}
        onConfirm={() => {
          const chosen = ending;
          setEnding(null);
          if (chosen) void end(chosen);
        }}
      />
    </section>
  );
}
