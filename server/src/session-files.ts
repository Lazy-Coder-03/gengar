import { readdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { errorKind } from './replies.ts';
import type { Store } from './store.ts';

const SESSION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export type SessionFiles = {
  /**
   * Removes what the agent wrote for deleted chats, and never throws: what is left waits for the
   * next call. An agent that is still exiting may write once more, so a session is looked for again
   * until `isAgentGone`, which only the start of the server can say.
   */
  removeLeft(input?: { isAgentGone: boolean }): Promise<void>;
};

export function createSessionFiles({
  store,
  configDirectory,
}: {
  store: Pick<Store, 'listLeftSessions' | 'forgetSession'>;
  /** Where the agent keeps its sessions. Without one, no session has files. */
  configDirectory?: string;
}): SessionFiles {
  return {
    async removeLeft({ isAgentGone } = { isAgentGone: false }) {
      try {
        for (const sessionId of await store.listLeftSessions()) {
          // What is named after the id is removed with all it holds.
          if (configDirectory !== undefined && SESSION_ID.test(sessionId)) {
            await removeNamedAfter(sessionId, configDirectory);
          }
          if (isAgentGone) await store.forgetSession(sessionId);
        }
      } catch (error) {
        console.error(
          `The session files of a deleted chat are not removed yet (${errorKind(error)})`,
        );
      }
    },
  };
}

/** The agent names a session's transcript and folders after its id, in several places. */
async function removeNamedAfter(sessionId: string, directory: string): Promise<void> {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.name.includes(sessionId)) {
      await rm(path, { recursive: true, force: true });
      // A link counts as no folder, so nothing outside is reached.
    } else if (entry.isDirectory()) {
      await removeNamedAfter(sessionId, path);
    }
  }
}
