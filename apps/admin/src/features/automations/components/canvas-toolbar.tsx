import { useReactFlow } from '@xyflow/react';
import { Network, Redo2, Undo2 } from 'lucide-react';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { canvasMessages as c } from '../lib/canvas-messages';
import { FIT_VIEW } from './canvas/view-controls';

type Props = {
  canUndo: boolean;
  canRedo: boolean;
  canTidy: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** Puts the cards back where the automatic layout has them. */
  onTidy: () => void;
};

/** Undo, redo and *Tidy up* in the header of the editor. */
export function CanvasToolbar(props: Props) {
  const t = useT();
  const { fitView } = useReactFlow();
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
      <Button
        disabled={!props.canTidy}
        onClick={() => {
          props.onTidy();
          requestAnimationFrame(() => {
            void fitView(FIT_VIEW);
          });
        }}
      >
        <Network aria-hidden="true" className="size-4" />
        {t(c.tidy)}
      </Button>
    </>
  );
}
