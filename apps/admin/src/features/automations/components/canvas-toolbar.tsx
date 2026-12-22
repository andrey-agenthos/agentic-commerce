import { Redo2, Undo2 } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { canvasMessages as c } from '../lib/canvas-messages';

type Props = {
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
};

/** Undo and redo in the header of the editor. */
export function CanvasToolbar(props: Props) {
  const t = useT();
  return (
    <>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t(c.undo)}
        disabled={!props.canUndo}
        onClick={props.onUndo}
      >
        <Undo2 aria-hidden="true" className="size-4" />
      </Button>
      <Button
        variant="ghost"
        size="icon"
        aria-label={t(c.redo)}
        disabled={!props.canRedo}
        onClick={props.onRedo}
      >
        <Redo2 aria-hidden="true" className="size-4" />
      </Button>
    </>
  );
}
