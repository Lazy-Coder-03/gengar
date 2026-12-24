// First, so that a component's own styles come after the shared ones.
import './tokens.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from './api.ts';
import { App } from './app.tsx';
import { createDrafts } from './drafts.ts';
import { createReplyStreams } from './reply-stream.ts';

const root = document.getElementById('root');
if (!root) throw new Error('index.html has no #root element');

const api = createApi();

createRoot(root).render(
  <StrictMode>
    <App api={api} openReplyStream={createReplyStreams(api)} drafts={createDrafts()} />
  </StrictMode>,
);
