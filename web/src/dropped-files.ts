import { useEffect, useRef, useState } from 'react';

const folders = new WeakSet<File>();

/** A browser gives a dropped folder as a file, and only the drop itself tells them apart. */
export function isDroppedFolder(file: File): boolean {
  return folders.has(file);
}

/**
 * Files dropped anywhere on the page go to `add`. True while files are held over the page. Without
 * `add`, or under an open dialog, a drop does nothing.
 */
export function useDroppedFiles(add: ((files: File[]) => void) | undefined): boolean {
  const [isHeldOver, setIsHeldOver] = useState(false);
  const latestAdd = useRef(add);
  useEffect(() => {
    latestAdd.current = add;
  }, [add]);

  useEffect(() => {
    // A picture of the page itself is dragged as a file too.
    let isFromThisPage = false;
    function holdsFiles({ dataTransfer }: DragEvent) {
      return !isFromThisPage && dataTransfer?.types.includes('Files') === true;
    }
    function adder() {
      return document.querySelector('dialog[open]') ? undefined : latestAdd.current;
    }

    function handleStart() {
      isFromThisPage = true;
    }
    function handleEnd() {
      isFromThisPage = false;
    }
    function handleOver(event: DragEvent) {
      if (!event.dataTransfer || !holdsFiles(event)) return;
      // Else the browser would open the file in place of the page.
      event.preventDefault();
      const canTake = adder() !== undefined;
      event.dataTransfer.dropEffect = canTake ? 'copy' : 'none';
      setIsHeldOver(canTake);
    }
    function handleLeave(event: DragEvent) {
      // Between two elements it names the one that is entered.
      if (event.relatedTarget === null) setIsHeldOver(false);
    }
    // The pointer does not move for the page during a drag, so one that ended unseen is over. The
    // end is not told either when the dragged element has left the page meanwhile.
    function handleMove() {
      isFromThisPage = false;
      setIsHeldOver(false);
    }
    function handleDrop(event: DragEvent) {
      setIsHeldOver(false);
      if (!event.dataTransfer || !holdsFiles(event)) return;
      event.preventDefault();
      const files = droppedFiles(event.dataTransfer);
      if (files.length > 0) adder()?.(files);
    }

    window.addEventListener('dragstart', handleStart);
    window.addEventListener('dragend', handleEnd);
    window.addEventListener('dragenter', handleOver);
    window.addEventListener('dragover', handleOver);
    window.addEventListener('dragleave', handleLeave);
    window.addEventListener('drop', handleDrop);
    window.addEventListener('pointermove', handleMove);
    return () => {
      window.removeEventListener('dragstart', handleStart);
      window.removeEventListener('dragend', handleEnd);
      window.removeEventListener('dragenter', handleOver);
      window.removeEventListener('dragover', handleOver);
      window.removeEventListener('dragleave', handleLeave);
      window.removeEventListener('drop', handleDrop);
      window.removeEventListener('pointermove', handleMove);
    };
  }, []);

  return isHeldOver && add !== undefined;
}

/** Has to run during the drop. Afterwards the browser tells nothing about it. */
function droppedFiles({ items }: DataTransfer): File[] {
  const files: File[] = [];
  for (const item of Array.from(items)) {
    const file = item.kind === 'file' ? item.getAsFile() : null;
    if (!file) continue;
    if (item.webkitGetAsEntry()?.isDirectory) folders.add(file);
    files.push(file);
  }
  return files;
}
