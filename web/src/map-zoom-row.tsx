import { MOST_ZOOM, WHOLE_MAP } from './map-view.ts';
import './map-zoom-row.css';

const STEP = 2;

type MapZoomRowProps = {
  zoom: number;
  isWhole: boolean; // and nothing is chosen
  isLoading: boolean;
  isTextLarge: boolean; // and has no room beside other words
  onZoom(factor: number): void;
  onWhole(): void;
};

/** What a finger does on the map, as buttons. One that can do nothing keeps its place. */
export function MapZoomRow({ zoom, isWhole, isLoading, ...props }: MapZoomRowProps) {
  const { isTextLarge, onZoom, onWhole } = props;
  const isNearest = zoom >= MOST_ZOOM;
  const isFarthest = zoom <= WHOLE_MAP.zoom;
  return (
    <div className="map-zoom-row" inert={isLoading} data-is-text-large={isTextLarge}>
      <button
        type="button"
        aria-disabled={isNearest}
        onClick={isNearest ? undefined : () => onZoom(STEP)}
      >
        Zoom in
      </button>
      <button
        type="button"
        aria-disabled={isFarthest}
        onClick={isFarthest ? undefined : () => onZoom(1 / STEP)}
      >
        Zoom out
      </button>
      <button type="button" aria-disabled={isWhole} onClick={isWhole ? undefined : onWhole}>
        Whole map
      </button>
    </div>
  );
}
