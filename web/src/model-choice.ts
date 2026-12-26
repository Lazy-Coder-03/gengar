import { useLayoutEffect, useState } from 'react';
import type { ChatFigures } from './chat-figures.ts';
import type { Choice, Effort, Model } from './types.ts';

export const FIRST_CHOICE: Choice = { model: 'sonnet', effort: 'medium' };
export const MODELS: Model[] = ['sonnet', 'opus', 'haiku', 'fable'];
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const NEW_CHAT = 'new';

// What the owner chose for the next message of a chat.
type OwnChoice = {
  choice: Choice;
  isAsked: boolean; // the owner agreed that its model reads the whole chat again
  chosenOver: Choice | undefined; // the choice of a tried text that stood in the box then
  figures: ChatFigures | undefined; // the chat's last read then
};

// By chat id, or 'new'.
type OwnChoices = Record<string, OwnChoice>;

export function modelName(model: Model): string {
  return model.charAt(0).toUpperCase() + model.slice(1);
}

export function choiceWords({ model, effort }: Choice): string {
  return `${modelName(model)}, ${effort}`;
}

/**
 * The model and effort that the next message of a chat goes with. Each chat keeps its own while the
 * page is open. `retryChoice` is what the text in the box was tried with.
 */
export function useModelChoice(
  chatKey: string,
  figures: ChatFigures | undefined,
  retryChoice: Choice | undefined,
) {
  const [ownChoices, setOwnChoices] = useState<OwnChoices>({});
  const own = ownChoices[chatKey];

  // In an effect, because a page that goes to another chat may first draw with the figures of the
  // one before, and React throws that drawing away.
  useLayoutEffect(() => {
    setOwnChoices((choices) => {
      const isDone = isSent(choices[chatKey], figures);
      return isDone ? without(choices, chatKey) : choices;
    });
  }, [chatKey, figures]);

  function choose(choice: Choice, isAsked = false) {
    const chosen = { choice, isAsked, chosenOver: retryChoice, figures };
    setOwnChoices((choices) => ({ ...choices, [chatKey]: chosen }));
  }

  /** For the chat that the new chat's first message makes. */
  function moveNewTo(chatId: string) {
    setOwnChoices((choices) => {
      const ofNewChat = choices[NEW_CHAT];
      if (!ofNewChat) return choices;
      return { ...without(choices, NEW_CHAT), [chatId]: ofNewChat };
    });
  }

  function forget(chatId: string) {
    setOwnChoices((choices) => without(choices, chatId));
  }

  const isRetryShown = retryChoice !== undefined && !isSameChoice(own?.chosenOver, retryChoice);
  if (isRetryShown) return { shown: retryChoice, isAsked: false, choose, moveNewTo, forget };
  const shown = own?.choice ?? figures?.lastAsked ?? FIRST_CHOICE;
  return { shown, isAsked: own?.isAsked ?? false, choose, moveNewTo, forget };
}

/**
 * A read that came after the choice shows a reply that was asked of it. The read before the choice
 * tells nothing: the owner may have chosen its model back while another one replies.
 */
function isSent(own: OwnChoice | undefined, figures: ChatFigures | undefined): boolean {
  if (!own || figures === own.figures) return false;
  return isSameChoice(figures?.lastAsked, own.choice);
}

function isSameChoice(one: Choice | undefined, other: Choice): boolean {
  return one?.model === other.model && one.effort === other.effort;
}

function without(choices: OwnChoices, chatKey: string): OwnChoices {
  const { [chatKey]: _left, ...others } = choices;
  return others;
}
