import { useEffect, useRef } from 'react';
import type { MemoriesPlace } from './chat-address.ts';
import { useDroppedFiles } from './dropped-files.ts';
import type { MemoriesApi } from './memories-types.ts';
import { OneMemory, type StatusLineWords } from './one-memory.tsx';
import type { ChatSummary } from './types.ts';
import './memories-page.css';

type MemoriesPageProps = StatusLineWords & {
  place: MemoriesPlace;
  api: MemoriesApi;
  chats: ChatSummary[]; // every one, to name those that a memory came from
  areChatsLoading: boolean;
  isReloading: boolean; // for a new login
  onLoginEnded(): void;
  onOpenAll(): void;
  onOpenMemory(memoryId: string): void;
  onOpenChat(chatId: string): void;
};

/** What stands under the bar at an address of the memories. */
export function MemoriesPage({ place, onOpenMemory, ...props }: MemoriesPageProps) {
  // Nothing here takes a file, and without this the browser would open a dropped one.
  useDroppedFiles(undefined);
  const memoryId = 'memoryId' in place ? place.memoryId : undefined;
  const regionRef = useRef<HTMLDivElement>(null);

  // What was pressed to come here can be gone, and the focus with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: each place takes the focus once
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    regionRef.current?.focus({ focusVisible: false });
  }, [memoryId]);

  return (
    // Each memory gets a page of its own, which starts at its top and fades in.
    // The focus on what scrolls lets the page keys scroll it.
    // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
    <div
      key={memoryId}
      ref={regionRef}
      className="memories-page"
      role="group"
      aria-label={memoryId === undefined ? 'Memories' : 'Memory'}
      tabIndex={-1}
    >
      {memoryId !== undefined && (
        <OneMemory memoryId={memoryId} onShowNewer={onOpenMemory} {...props} />
      )}
    </div>
  );
}
