import { cardKind } from './command-card-state.ts';
import type { ExplanationState } from './explanation-state.ts';
import type { Answer, Api, Command, Failure } from './types.ts';

type AnswerListener = (commandId: string, answer: Answer<string>) => void;

export type ExplanationLine = ReturnType<typeof createExplanationLine>;

/**
 * Asks for the explanations of the commands on the page, one at a time. Each first request for a
 * text is paid, so a command is asked for once until the page is reloaded, whatever became of that
 * request, and after that only when the owner asks again.
 */
export function createExplanationLine(explainCommand: Api['explainCommand']) {
  let shown: { chatId: string | undefined; commands: Command[] } = {
    chatId: undefined,
    commands: [],
  };
  // The one request that waits for its answer, also after its chat was left or deleted.
  let out: { chatId: string | undefined; commandId: string } | undefined;
  // The chat of each command asked for.
  const askedChatIds = new Map<string, string | undefined>();
  const failures = new Map<string, ExplanationState>();
  // A read asked for before an explanation was stored does not have it yet.
  const texts = new Map<string, string>();
  const goneChatIds = new Set<string | undefined>();
  let states: Record<string, ExplanationState> = {};
  let showChange = () => {};
  let tellAnswer: AnswerListener = () => {};

  function subscribe(listener: () => void) {
    showChange = listener;
    return () => {
      showChange = () => {};
    };
  }

  /** An answer is told to whoever shows a chat now, also when the chat it was asked for was left. */
  function follow(listener: AnswerListener) {
    tellAnswer = listener;
    return () => {
      tellAnswer = () => {};
    };
  }

  /** Takes the place of what was shown before, so what is no longer there leaves the line. */
  function show(chatId: string | undefined, commands: Command[]) {
    const waiting = commands.filter((command) => cardKind(command) === 'waiting');
    const cannotRun = commands.filter((command) => cardKind(command) === 'cannot-run');
    shown = { chatId, commands: [...waiting, ...cannotRun] };
    askNext();
  }

  function askAgain(commandId: string) {
    if (!failures.delete(commandId)) return;
    askedChatIds.delete(commandId);
    askNext();
  }

  /**
   * Nothing more is asked for a chat that is gone, what came for it is forgotten, and an answer
   * still to come is dropped.
   */
  function dropChat(goneChatId: string) {
    goneChatIds.add(goneChatId);
    for (const [commandId, chatId] of askedChatIds) {
      if (chatId !== goneChatId) continue;
      failures.delete(commandId);
      texts.delete(commandId);
    }
    showStates();
  }

  function commandsInLine() {
    if (goneChatIds.has(shown.chatId)) return [];
    return shown.commands.filter(
      ({ id, explanation }) => explanation === null && !askedChatIds.has(id),
    );
  }

  async function askNext() {
    const [next] = commandsInLine();
    if (out || !next) {
      showStates();
      return;
    }
    const asked = { chatId: shown.chatId, commandId: next.id };
    out = asked;
    askedChatIds.set(asked.commandId, asked.chatId);
    showStates();
    const answer = await explainCommand(asked.commandId);
    out = undefined;
    if (!goneChatIds.has(asked.chatId)) {
      if (!answer.ok) failures.set(asked.commandId, stateAfter(answer.failure));
      else if (hasWords(answer.value)) texts.set(asked.commandId, answer.value);
      else failures.set(asked.commandId, { kind: 'none' });
      tellAnswer(asked.commandId, answer);
    }
    askNext();
  }

  function showStates() {
    states = Object.fromEntries(failures);
    for (const { id } of commandsInLine()) states[id] = { kind: 'on-its-way' };
    if (out && !goneChatIds.has(out.chatId)) states[out.commandId] = { kind: 'on-its-way' };
    showChange();
  }

  /** The messages with every explanation that came since they were read. */
  function withTexts<Message extends { commands: Command[] }>(messages: Message[]): Message[] {
    return messages.map((message) => {
      if (!message.commands.some(({ id }) => texts.has(id))) return message;
      const commands = message.commands.map((command) => ({
        ...command,
        explanation: command.explanation ?? texts.get(command.id) ?? null,
      }));
      return { ...message, commands };
    });
  }

  return { subscribe, read: () => states, follow, show, askAgain, dropChat, withTexts };
}

/** An empty or blank text explains nothing, so it counts as no explanation. */
export function hasWords(explanation: string | null): boolean {
  return explanation !== null && explanation.trim() !== '';
}

function stateAfter(failure: Failure): ExplanationState {
  if (failure.kind !== 'refused') return { kind: 'no-answer' };
  // The model gave none. Another sentence says nothing more.
  if (failure.status === 502) return { kind: 'none' };
  const { status, sentence } = failure;
  return { kind: 'refused', sentence, canAskAgain: status !== 409 };
}
