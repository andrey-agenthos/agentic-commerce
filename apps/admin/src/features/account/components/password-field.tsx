import { useState, type ComponentProps } from 'react';
import { useT } from '../../../shared/i18n';
import { Button, Input } from '../../../shared/ui';
import { securityMessages } from '../security-messages';

/** A password input with a show/hide toggle (F01 §12.1). */
export function PasswordField(props: Omit<ComponentProps<typeof Input>, 'type'>) {
  const t = useT();
  const [shown, setShown] = useState(false);
  return (
    <div className="flex gap-2">
      <Input {...props} type={shown ? 'text' : 'password'} />
      <Button
        variant="ghost"
        aria-pressed={shown}
        onClick={() => {
          setShown(!shown);
        }}
      >
        {t(shown ? securityMessages.common.hidePassword : securityMessages.common.showPassword)}
      </Button>
    </div>
  );
}
