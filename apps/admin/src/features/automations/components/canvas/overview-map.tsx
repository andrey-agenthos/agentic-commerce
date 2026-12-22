import { MiniMap, useReactFlow } from '@xyflow/react';
import { useT } from '../../../../shared/i18n';
import { canvasMessages as c } from '../../lib/canvas-messages';

/** The whole automation in small: click a place to go there, or drag to move along. */
export function OverviewMap() {
  const t = useT();
  const { getZoom, setCenter } = useReactFlow();
  return (
    <MiniMap
      pannable
      zoomable
      width={132}
      height={100}
      ariaLabel={t(c.minimap)}
      className="max-sm:hidden!"
      onClick={(_event, { x, y }) => {
        void setCenter(x, y, { zoom: getZoom(), duration: 200 });
      }}
    />
  );
}
