export type ChatSummary = {
  id: string;
  title: string | null; // null until the server has made one
  // Empty when the chat has no message; empty or blanks when it began with files alone.
  firstWords: string;
  beganWithFilesAlone: boolean; // its first message has a file and no words
  hasRunningReply: boolean; // when the list was read
  createdAt: string;
  archivedAt: string | null;
};

export type ReplyStatus = 'running' | 'done' | 'stopped' | 'failed' | 'interrupted';

// One tool call of a reply. The README calls it a step.
export type ToolCall = {
  id: string;
  parentToolCallId: string | null;
  name: string;
  status: string; // running, done, failed, interrupted or taken_back
  textPosition: number; // the reply's text before this index came before the step
  inputText: string;
  isInputCut: boolean;
  result: string | null;
  isResultCut: boolean;
};

// A step with all that is stored of it, as it is now.
export type WholeToolCall = {
  id: string;
  replyId: string;
  parentToolCallId: string | null;
  name: string;
  status: string;
  input: unknown; // the value itself, not its JSON text
  result: string | null;
};

export type Command = {
  id: string;
  replyId: string;
  askedByToolCallId: string | null;
  command: string;
  timeout: number | null; // milliseconds
  status: string; // waiting, allowed, denied, used or always_allowed
  isSudo: boolean;
  protectedService: string | null;
  waitsBecause: string | null;
  warning: string | null;
  cannotRunMessage: string | null;
  // Why a waiting command of a loop's run can no longer be allowed. Null for every other one.
  loopClosed?: 'ended' | 'deleted' | 'run_ended' | null;
  canAlwaysAllow: boolean;
  isAlwaysAllowed: boolean; // its text runs without asking, at the moment of the read
  explanation: string | null;
  usedByToolCallId: string | null;
  createdAt: string;
  decidedAt: string | null;
};

// A command text that runs without asking, in every chat.
export type AlwaysAllowedCommand = { id: string; command: string; createdAt: string };

export type Model = 'sonnet' | 'opus' | 'haiku' | 'fable';
export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type Choice = { model: Model; effort: Effort };

// The three input counts add up to the whole input.
export type Usage = {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
};

// What the model held of a chat when a reply ended.
export type ContextUse = {
  tokens: number;
  limitTokens: number;
  compactsAtTokens?: number; // missing when it does not compact by itself
  parts: { name: string; tokens: number }[];
};

export type Credit = {
  usedUsd: number;
  sizeUsd: number;
  cycleStart: string;
  cycleEnd: string;
};

// A file the server keeps. The id is a digit string, and the name is the one it was chosen with.
export type SentFile = { id: string; name: string; mediaType: string; sizeBytes: number };

// A file of the message box, from the choice until its message is sent.
export type ChosenFile = {
  key: string; // the page's own, the same over every state
  name: string;
  state: 'getting-ready' | 'on-its-way' | 'being-checked' | 'there' | 'failed';
  percent?: number;
  sentence?: string; // with its full stop
  canTryAgain: boolean;
  isNews: boolean; // false for a failure found when a draft was opened again
  file?: SentFile; // from `there` on
  drawing?: HTMLCanvasElement;
  isPicture?: boolean; // known from the choice on, before there is a drawing
};

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant' | 'clear'; // clear marks where the chat was cleared
  text: string;
  status: ReplyStatus | null;
  error: string | null;
  lastEventNumber: number | null;
  sendId: string | null; // null on replies and older messages
  createdAt: string;
  files: SentFile[]; // empty on a message that is not the owner's
  toolCalls: ToolCall[];
  commands: Command[];
  // Null on a message that is no reply, and on a reply where it is not known.
  model: Model | null;
  effort: Effort | null;
  costUsd: number | null;
  usage: Usage | null;
  contextUse: ContextUse | null;
};

export type MemoryKind = 'person' | 'project' | 'preference' | 'plan' | 'decision';

// A memory as a chat's lists show it.
export type ChatMemory = {
  id: string;
  text: string;
  kind: MemoryKind;
  isPinned: boolean;
  isReplaced: boolean;
  createdAt: string;
};

// What the delete of a chat would mean for the memories with a source in it. The sentences are
// the server's.
export type ChatMemoryLists = {
  deleted: ChatMemory[];
  staying: (ChatMemory & { reason: string })[];
  olderVersionsNote: string;
};

// What the owner decided for each memory in `deleted`, and which of them the page showed as pinned.
export type MemoryDecision = {
  deletedMemoryIds: string[];
  keptMemoryIds: string[];
  pinnedMemoryIds: string[];
};

// One step of a chat that saved a memory or found it saved already.
export type MemorySave = {
  id: string;
  replyId: string;
  toolCallId: string | null; // null when the step was not stored
  memoryId: string;
  text: string | null; // null when nothing holds it any more
  isRepeat: boolean;
  leftOut: string[];
  // The pinned ones first.
  replaced: { id: string; text: string | null; wasPinned: boolean; isCurrent: boolean }[];
  tookOverPin: boolean;
  state: 'current' | 'undone' | 'replaced' | 'gone';
  replacedByText: string | null;
  canUndo: boolean;
  isPinned: boolean;
  isPinSuggested: boolean;
};

export type LastBackup = {
  isLate: boolean;
  lastGoodAt: string | null; // null when none is known
};

export type Failure =
  | { kind: 'login-ended' }
  | { kind: 'no-connection' }
  // `body` is the parsed JSON of the refusal, and is missing when it is none.
  | { kind: 'refused'; status: number; sentence: string; body?: unknown };

export type Answer<Value> = { ok: true; value: Value } | { ok: false; failure: Failure };

// `always-allow` allows the command and, from then on, its text in every chat.
export type Decision = 'allow' | 'deny' | 'always-allow';

export type Api = {
  checkLogin(): Promise<Answer<undefined>>;
  listChats(): Promise<Answer<ChatSummary[]>>;
  readChat(chatId: string): Promise<Answer<ChatMessage[]>>;
  createChat(): Promise<Answer<string>>; // the chat id
  archiveChat(chatId: string): Promise<Answer<undefined>>;
  unarchiveChat(chatId: string): Promise<Answer<undefined>>;
  // Without a decision the server deletes only a chat that would take no memory with it.
  deleteChat(chatId: string, decision?: MemoryDecision): Promise<Answer<undefined>>;
  // Both are refused once the chat has a newer message, so a request that arrives late does nothing.
  clearChat(chatId: string, lastMessageId: string): Promise<Answer<undefined>>;
  compactChat(chatId: string, lastMessageId: string): Promise<Answer<string>>; // the reply id
  readCredit(): Promise<Answer<Credit>>;
  readLastBackup(): Promise<Answer<LastBackup>>;
  // Gives the reply id.
  sendMessage(
    chatId: string,
    text: string,
    sendId: string,
    choice: Choice,
    files: Pick<SentFile, 'id' | 'name'>[],
  ): Promise<Answer<string>>;
  // Tells whole percents that only grow, from 1 on. `end` gives up, and the answer is then
  // `no-connection`.
  uploadFile(
    bytes: Blob,
    onProgress: (percent: number) => void,
  ): { answer: Promise<Answer<Omit<SentFile, 'name'>>>; end(): void };
  readFile(fileId: string): Promise<Answer<Blob>>;
  stopReply(replyId: string): Promise<Answer<undefined>>;
  // The id of the reply that an allow started, and nothing for a deny.
  decideCommand(commandId: string, decision: Decision): Promise<Answer<string | undefined>>;
  // What the command does. The first request for a text makes a paid call. After a call that gave
  // no explanation, only a request with `isAskedAgain` makes another one.
  explainCommand(commandId: string, isAskedAgain?: boolean): Promise<Answer<string>>;
  listAlwaysAllowedCommands(): Promise<Answer<AlwaysAllowedCommand[]>>; // oldest first
  // The id is the entry's own in that list, not the id of the command that was decided.
  removeAlwaysAllowedCommand(id: string): Promise<Answer<undefined>>;
  readToolCall(id: string): Promise<Answer<WholeToolCall>>;
  // The same for the command of a step.
  explainToolCall(id: string, isAskedAgain?: boolean): Promise<Answer<string>>;
  readChatMemories(chatId: string): Promise<Answer<ChatMemoryLists>>;
  readMemorySaves(chatId: string): Promise<Answer<MemorySave[]>>; // oldest first
  // Takes back that one step, and only while it is the memory's latest.
  undoMemorySave(memoryId: string, saveId: string): Promise<Answer<undefined>>;
  setMemoryPinned(memoryId: string, isPinned: boolean): Promise<Answer<undefined>>;
};

export type ReplyEnd = {
  status: Exclude<ReplyStatus, 'running'>;
  error?: string;
  saved: boolean;
};

export type ReplyStreamListener = {
  onText(text: string): void;
  onToolCall(toolCall: ToolCall): void; // a step that began, or one that changed
  onCommandWaiting(commandId: string): void;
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

export type DraftPart = {
  text: string;
  sendId?: string; // this exact text was tried
  choice?: Choice; // the model and effort it was tried with
  files?: SentFile[]; // in the order chosen, missing for none
  parts?: DraftPart[]; // the texts of two tabs it was joined from, top to bottom
  // The sendId of the message in the chat it was put back from, on purpose. Neither that
  // message nor one above it in the chat takes these words out of the box, whichever tab finds it.
  putBackFrom?: string;
};

export type Draft = DraftPart & {
  chatId?: string; // the chat a new chat's first send made
  notSentUntold?: true; // its send failed while the owner was at another chat
};

export type TriedText = {
  text: string;
  sendId: string;
  choice?: Choice;
  files?: SentFile[];
};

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
  id: string; // for a message just sent and its reply, one of the page's own until the server gives one
  key: string; // stays the same from the press on Send, over the answer and every load
  role: ChatMessage['role'];
  text: string;
  readLength: number; // how much of the text was read from the server and did not stream in
  status: ReplyStatus | 'end-not-saved' | null;
  error: string | null;
  files: SentFile[];
  toolCalls: ToolCall[];
  commands: Command[];
};

export type LedgePhase = 'idle' | 'sending' | 'running' | 'stopping';

export type Notice = {
  text: string;
  tone?: 'plain'; // tells how things are, and not that something went wrong
  // Stands for an act that has no result yet. `text` and the button are hidden and keep their room.
  textWhileAsked?: string;
  isSaidByStatusLine?: boolean;
  // With a busy word the act is under way: the button takes no press and soon shows the word.
  action?: { label: string; onPress(): void; busyWord?: string };
};
