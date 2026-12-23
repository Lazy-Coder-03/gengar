export type ChatSummary = { id: string; firstWords: string; createdAt: string };

export type ReplyStatus = 'running' | 'done' | 'stopped' | 'failed' | 'interrupted';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status: ReplyStatus | null;
  error: string | null;
  lastEventNumber: number | null;
  sendId: string | null; // null on replies and older messages
  createdAt: string;
};

export type Failure =
  | { kind: 'login-ended' }
  | { kind: 'no-connection' }
  | { kind: 'refused'; status: number; sentence: string };

export type Answer<Value> = { ok: true; value: Value } | { ok: false; failure: Failure };

export type Api = {
  checkLogin(): Promise<Answer<undefined>>;
  listChats(): Promise<Answer<ChatSummary[]>>;
  readChat(chatId: string): Promise<Answer<ChatMessage[]>>;
  createChat(): Promise<Answer<string>>; // the chat id
  sendMessage(chatId: string, text: string, sendId: string): Promise<Answer<string>>; // the reply id
  stopReply(replyId: string): Promise<Answer<undefined>>;
};

export type ReplyEnd = {
  status: Exclude<ReplyStatus, 'running'>;
  error?: string;
  saved: boolean;
};

export type ReplyStreamListener = {
  onText(text: string): void;
  onFinished(end: ReplyEnd): void;
  onConnection(connected: boolean): void;
  onLoginEnded(): void;
};

// Returns the function that closes the stream.
export type OpenReplyStream = (
  replyId: string,
  afterEventNumber: number,
  listener: ReplyStreamListener,
) => () => void;

export type Draft = {
  text: string;
  sendId?: string; // this exact text was tried
  chatId?: string; // the chat a new chat's first send made
};

export type TriedText = { text: string; sendId: string };

// Tells what other tabs do with a draft.
export type DraftListener = {
  onChanged(before: Draft, now: Draft): void; // a cleared draft is an empty one
  onAllCleared(): void; // the whole storage was cleared, which says nothing about the draft
};

// The key is a chat id, or 'new'.
export type Drafts = {
  read(chatKey: string): Draft;
  write(chatKey: string, draft: Draft): void;
  clear(chatKey: string): void;
  follow(chatKey: string, listener: DraftListener): () => void; // returns the function that lets go
  // The chats made for first sends, and what was tried in them. They are known after the draft is gone.
  keepMadeChat(chatId: string, tried: TriedText): void;
  madeChat(sendId: string): string | undefined;
  textsTriedIn(chatId: string): TriedText[];
  forgetTriedText(sendId: string): void; // the made chat stays known by the sendId
  forgetMadeChat(chatId: string): void;
  isStorageLost(): boolean; // emptied or refused, so a draft that is gone tells nothing
};

export type ShownMessage = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  status: ReplyStatus | 'end-not-saved' | null;
  error: string | null;
};

export type LedgePhase = 'idle' | 'sending' | 'running' | 'stopping';

export type Notice = { text: string; action?: { label: string; onPress(): void } };
