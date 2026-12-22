import { Panel, useReactFlow } from '@xyflow/react';
import { Maximize, Minus, Plus } from 'lucide-react';
import { useT } from '../../../../shared/i18n';
import { Button } from '../../../../shared/ui';
import { canvasMessages as c } from '../../lib/canvas-messages';

export const FIT_VIEW = { padding: '8%' as const, maxZoom: 1 };

/** Zoom in, zoom out and show everything, bottom left. */
export function ViewControls() {
  const t = useT();
  const { zoomIn, zoomOut, fitView } = useReactFlow();
  const controls = [
    { label: c.zoomIn, icon: Plus, run: () => zoomIn() },
    { label: c.zoomOut, icon: Minus, run: () => zoomOut() },
    { label: c.fit, icon: Maximize, run: () => fitView(FIT_VIEW) },
  ];
  return (
    <Panel position="bottom-left" className="flex flex-col gap-1">
      {controls.map(({ label, icon: Icon, run }) => (
        <Button
          key={label.key}
          size="icon"
          className="text-muted-fg"
          aria-label={t(label)}
          onClick={() => {
            void run();
          }}
        >
          <Icon aria-hidden="true" className="size-4" />
        </Button>
      ))}
    </Panel>
  );
}
