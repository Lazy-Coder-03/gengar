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

// The key is a chat id, or 'new'.
export type Drafts = {
  read(chatKey: string): Draft;
  write(chatKey: string, draft: Draft): void;
  clear(chatKey: string): void;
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
