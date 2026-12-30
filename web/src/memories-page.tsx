import { useDroppedFiles } from './dropped-files.ts';
import './memories-page.css';

/** What stands under the bar at an address of the memories. */
export function MemoriesPage() {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  return <div className="memories-page" />;
}
