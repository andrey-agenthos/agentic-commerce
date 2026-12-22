import { Ellipsis, type LucideIcon } from 'lucide-react';
import { formMessages } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import {
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../shared/ui';

export type EditorAction = {
  key: string;
  label: string;
  icon?: LucideIcon;
  disabled?: boolean;
  run: () => void;
};

/** The secondary buttons of the editor's header; on a phone they are one menu. */
export function EditorActions({ actions }: { actions: readonly EditorAction[] }) {
  const t = useT();
  return (
    <>
      {actions.map(({ key, label, icon: Icon, disabled = false, run }) => (
        <Button key={key} className="max-sm:hidden" disabled={disabled} onClick={run}>
          {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
          {label}
        </Button>
      ))}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="icon" className="sm:hidden" aria-label={t(formMessages.moreActions)}>
            <Ellipsis aria-hidden="true" className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {actions.map(({ key, label, icon: Icon, disabled = false, run }) => (
            <DropdownMenuItem key={key} disabled={disabled} onSelect={run}>
              {Icon ? <Icon aria-hidden="true" className="size-4" /> : null}
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  );
}
