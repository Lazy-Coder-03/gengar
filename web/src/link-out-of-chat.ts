import { useCallback, useEffect, useRef } from 'react';

const LIST = '.message-list';

/** The list is gone meanwhile, and the same address can stand in it more than once. */
type LinkPlace = { chatKey: string; address: string; index: number };

/**
 * The link in the messages that led from the chat to another page. `find` gives it again once the
 * chat is back, and `forget` is for a way back that should begin at the end of the chat.
 */
export function useLinkOutOfChat(chatKey: string) {
  const left = useRef<LinkPlace>(undefined);

  useEffect(() => {
    // Before the press leads away.
    function notePress({ target }: MouseEvent) {
      const link = target instanceof Element ? target.closest(`${LIST} a[href^="/"]`) : null;
      if (link) left.current = placeOf(link, chatKey);
      // A press in the messages is a newer place of the owner, and one on another page is not.
      else if (document.querySelector(LIST)) left.current = undefined;
    }
    document.addEventListener('click', notePress, { capture: true });
    return () => document.removeEventListener('click', notePress, { capture: true });
  }, [chatKey]);

  const find = useCallback((): HTMLElement | undefined => {
    if (left.current?.chatKey !== chatKey) return undefined;
    return linksTo(left.current.address)[left.current.index];
  }, [chatKey]);

  const forget = useCallback(() => {
    left.current = undefined;
  }, []);

  return { find, forget };
}

function placeOf(link: Element, chatKey: string): LinkPlace {
  const address = link.getAttribute('href') ?? '';
  return { chatKey, address, index: linksTo(address).indexOf(link as HTMLElement) };
}

function linksTo(address: string): HTMLElement[] {
  return [...document.querySelectorAll<HTMLElement>(`${LIST} a[href="${CSS.escape(address)}"]`)];
}
