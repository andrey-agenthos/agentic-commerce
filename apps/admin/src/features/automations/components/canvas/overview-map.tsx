import { MiniMap, useNodesStore, useReactFlow, useViewportStore } from '@xyflow/react';
import { useT } from '../../../../shared/i18n';
import { cn } from '../../../../shared/ui';
import { canvasMessages as c } from '../../lib/canvas-messages';
import { CARD_HEIGHT, CARD_WIDTH, mapInTheWay } from '../../lib/geometry';

const SIZE = { width: 132, height: 100 };

/** The whole automation in small: click a place to go there, or drag to move along. */
export function OverviewMap() {
  const t = useT();
  const { getZoom, setCenter } = useReactFlow();
  // Hidden, not removed: a drag on the map may be what brings every card into view.
  const cards = useNodesStore(({ nodes }) => nodes);
  const hidden = useViewportStore(({ transform: [x, y, zoom], width, height }) =>
    mapInTheWay(
      cards.map(({ position, measured }) => ({
        ...position,
        width: measured?.width ?? CARD_WIDTH,
        height: measured?.height ?? CARD_HEIGHT,
      })),
      { x, y, zoom, width, height },
      SIZE,
    ),
  );
  return (
    <MiniMap
      pannable
      zoomable
      {...SIZE}
      ariaLabel={t(c.minimap)}
      className={cn('max-sm:hidden!', hidden && 'invisible')}
      onClick={(_event, { x, y }) => {
        void setCenter(x, y, { zoom: getZoom(), duration: 200 });
      }}
    />
  );
}
