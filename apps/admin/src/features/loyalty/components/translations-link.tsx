import { Link, useParams } from '@tanstack/react-router';
import { useT } from '../../../shared/i18n';
import { loyaltyMessages } from '../lib/messages';

/** Opens the F05 translation editor of a loyalty entity's texts. */
export function TranslationsLink({
  entityType,
  entityId,
}: {
  entityType:
    | 'loyalty_program'
    | 'loyalty_tier'
    | 'loyalty_earn_rule'
    | 'loyalty_reward'
    | 'referral_program';
  entityId: string;
}) {
  const t = useT();
  const { orgSlug, storeSlug, envSlug } = useParams({ strict: false });
  if (!orgSlug || !storeSlug || !envSlug) return null;
  return (
    <Link
      to="/$orgSlug/$storeSlug/$envSlug/translations/$entityType/$entityId"
      params={{ orgSlug, storeSlug, envSlug, entityType, entityId }}
      className="text-sm underline"
    >
      {t(loyaltyMessages.translations)}
    </Link>
  );
}
