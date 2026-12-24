// A browser's toolbars take less than this from the page; an on-screen keyboard takes more.
const KEYBOARD_AT_LEAST_PIXELS = 150;

const PROPERTIES = ['--app-height', '--app-top', '--safe-area-bottom'];

function showVisibleArea(viewport: VisualViewport): void {
  // A pinch zoom shrinks the visible area too, and the page must keep its size to be zoomed.
  if (viewport.scale !== 1) return;

  const root = document.documentElement;
  root.style.setProperty('--app-height', `${viewport.height}px`);
  root.style.setProperty('--app-top', `${viewport.offsetTop}px`);

  const covered = root.clientHeight - viewport.height;
  if (covered < KEYBOARD_AT_LEAST_PIXELS) {
    root.style.removeProperty('--safe-area-bottom');
    return;
  }
  // The keyboard covers the home indicator, so the ledge needs no room for it.
  root.style.setProperty('--safe-area-bottom', '0px');
}

// Keeps the page as tall as what the on-screen keyboard leaves visible. Returns the stop function.
export function followVisibleHeight(): () => void {
  const viewport = window.visualViewport;
  const update = () => {
    if (viewport) showVisibleArea(viewport);
  };

  if (viewport) {
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
  } else {
    document.documentElement.style.setProperty('--app-height', '100dvh');
  }

  return () => {
    viewport?.removeEventListener('resize', update);
    viewport?.removeEventListener('scroll', update);
    for (const property of PROPERTIES) {
      document.documentElement.style.removeProperty(property);
    }
  };
}
