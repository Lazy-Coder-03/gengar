// First, so that a component's own styles come after the shared ones.
import './tokens.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api.ts';
import { App, tellUploadLoginEnded } from './app.tsx';
import { createDrafts } from './drafts.ts';
import { createLoopsApi } from './loops-api.ts';
import { createMeetingApi } from './meeting-api.ts';
import { createMemoriesApi } from './memories-api.ts';
import { createPushApi } from './push-api.ts';
import { registerWorker } from './push-device.ts';
import { listenForTaps } from './reminder-notifications-tap.ts';
import { createRemindersApi } from './reminders-api.ts';
import { createReplyStreams } from './reply-stream.ts';
import { createUploads } from './uploads.ts';

listenForTaps();

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

const api = createApi();
const drafts = createDrafts();
const uploads = createUploads({ api, drafts, onLoginEnded: tellUploadLoginEnded });

createRoot(root).render(
  <StrictMode>
    <App
      api={api}
      memoriesApi={createMemoriesApi()}
      remindersApi={createRemindersApi()}
      loopsApi={createLoopsApi()}
      pushApi={createPushApi()}
      meetingApi={createMeetingApi()}
      openReplyStream={createReplyStreams(api)}
      drafts={drafts}
      uploads={uploads}
    />
  </StrictMode>,
);

// Not in development, where the address can be that of another project tomorrow.
if (import.meta.env.PROD) void registerWorker();
