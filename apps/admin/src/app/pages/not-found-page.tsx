import { Link, useParams } from '@tanstack/react-router';
import { useT } from '../../shared/i18n';
import { MessagePage } from '../components/message-page';
import { shellMessages } from '../messages';

/** 404. Inside a store dashboard it says which environment it looked in (F25 12.24). */
export function NotFoundPage() {
  const t = useT();
  const { orgSlug, storeSlug, envSlug } = useParams({ strict: false });
  const inStore = orgSlug !== undefined && storeSlug !== undefined && envSlug !== undefined;
  return (
    <MessagePage
      title={t(shellMessages.errors.notFoundTitle)}
      actions={
        inStore ? (
          <Link
            to="/$orgSlug/$storeSlug/$envSlug"
            params={{ orgSlug, storeSlug, envSlug }}
            className="border-border-strong bg-subtle rounded-md border px-3 py-1.5 text-sm font-medium"
          >
            {t(shellMessages.errors.goHome)}
          </Link>
        ) : null
      }
    >
      <p>
        {inStore
          ? t(shellMessages.errors.notFoundBody, { environment: envSlug })
          : t(shellMessages.errors.notFoundBodyGeneric)}
      </p>
    </MessagePage>
  );
}
