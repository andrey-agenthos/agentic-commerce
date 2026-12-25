import { RELATION_RULE_TEMPLATE_VALUES } from '@commerce/contracts';
import { Link } from '@tanstack/react-router';
import { useState, type ReactNode } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Dialog } from '../../../shared/ui';
import { ruleMessages as m } from '../lib/rule-messages';
import type { StoreParams } from './rules-tab';

/** "Create rule" with the template picker (§12.4 step 1): each card opens the builder prefilled. */
export function NewRuleButton({
  params,
  variant = 'primary',
  children,
}: {
  params: StoreParams;
  variant?: 'primary' | 'secondary';
  children: ReactNode;
}) {
  const t = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button
        variant={variant}
        onClick={() => {
          setOpen(true);
        }}
      >
        {children}
      </Button>
      <Dialog open={open} onOpenChange={setOpen} title={t(m.templates.title)} variant="large">
        <ul className="grid grid-cols-1 gap-3 p-1 sm:grid-cols-2">
          {RELATION_RULE_TEMPLATE_VALUES.map((template) => (
            <li key={template}>
              <Link
                to="/$orgSlug/$storeSlug/$envSlug/merchandising/rules/new"
                params={params}
                search={{ template }}
                aria-label={t(m.template[template])}
                className="border-border hover:bg-subtle flex h-full flex-col gap-1 rounded-lg border p-3"
              >
                <span className="text-sm font-medium">{t(m.template[template])}</span>
                <span className="text-muted-fg text-xs">{t(m.templates.body[template])}</span>
              </Link>
            </li>
          ))}
        </ul>
      </Dialog>
    </>
  );
}
