import { STEP_TEXTS } from '@commerce/contracts';
import { Plus } from 'lucide-react';
import { useT } from '../../../../shared/i18n';
import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../../../shared/ui';
import { STEP_TYPES, type Output } from '../../lib/graph';
import { STEP_ICONS } from '../step-icons';
import { useCanvasActions } from './context';

type Props = { output: Output; label: string; dashed?: boolean };

/** The "+" on a line or an open end: choose which step goes there. */
export function InsertMenu({ output, label, dashed = false }: Props) {
  const t = useT();
  const { highlight, onInsert } = useCanvasActions();
  const active = highlight?.from === output.from && highlight.port === output.port;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="icon"
          aria-label={label}
          className={cn(
            'nodrag nopan text-muted-fg pointer-events-auto size-6! rounded-full',
            dashed && 'border-dashed',
            active && 'glow-selected border-accent! text-accent! scale-125',
          )}
        >
          <Plus aria-hidden="true" className="size-3.5" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center">
        {STEP_TYPES.map((type) => {
          const Icon = STEP_ICONS[type];
          return (
            <DropdownMenuItem
              key={type}
              onSelect={() => {
                onInsert(output, type);
              }}
            >
              <Icon aria-hidden="true" className="size-4" />
              {t(STEP_TEXTS[type])}
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
