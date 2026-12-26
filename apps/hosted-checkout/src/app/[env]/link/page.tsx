import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { keyCaller } from '../../../lib/caller';
import { retryPath } from '../../../lib/link-problem';
import { m } from '../../../lib/messages';
import { translator } from '../../../lib/translate';
import { uiMessages } from '../../../lib/ui-messages';
import { Busy } from '../../../shared/ui/busy';
import { PageLanguage } from '../../../shared/ui/page-language';

// Where a cart link (§8.7) or a recovery link (§8.10) that opens no checkout ends: the reason in
// the visitor's language, and another try when only the API failed.

type Props = {
  params: Promise<{ env: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const caller = keyCaller((await params).env);
  const ui = caller === null ? null : await uiMessages(caller, null);
  return { title: translator(ui).t(m.title) };
}

export default async function LinkPage({ params, searchParams }: Props) {
  const { env } = await params;
  const caller = keyCaller(env);
  if (caller === null) notFound();
  const ui = await uiMessages(caller, null);
  const again = retryPath(env, (await searchParams)['again']);
  if (again !== null) return <Busy ui={ui} again={again} />;
  return (
    <main className="hc-center" lang={ui.locale}>
      <PageLanguage locale={ui.locale} />
      <p>{translator(ui).t(m.not_found)}</p>
    </main>
  );
}
