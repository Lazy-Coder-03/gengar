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
  // The chat's last read at the choice, or a later one made while a tried text stood in the box.
  // Only a read after it can end the choice.
  figures: ChatFigures | undefined;
};

// By chat id, or 'new'.
type OwnChoices = Record<string, OwnChoice>;

/** The server's names may change before the page does, so a name outside the lists is not known. */
export function knownChoice(model: unknown, effort: unknown): Choice | undefined {
  const knownModel = MODELS.find((name) => name === model);
  const knownEffort = EFFORTS.find((name) => name === effort);
  if (!knownModel || !knownEffort) return undefined;
  return { model: knownModel, effort: knownEffort };
}

export function modelName(model: Model): string {
  return model.charAt(0).toUpperCase() + model.slice(1);
}

export function choiceWords({ model, effort }: Choice): string {
  return `${modelName(model)}, ${effort}`;
}

/**
 * The model and effort that the next message of a chat goes with. Each chat keeps its own while the
 * page is open. `retryChoice` is what the text in the box was tried with. It goes again with that,
 * and a choice made since the press counts from the next message.
 */
export function useModelChoice(
  chatKey: string,
  figures: ChatFigures | undefined,
  retryChoice: Choice | undefined,
) {
  const [ownChoices, setOwnChoices] = useState<OwnChoices>({});
  const own = ownChoices[chatKey];

  // A new read that shows a reply asked of the choice ends it, but not while words wait that go again
  // with another one. In an effect, because a page that goes to another chat may first draw with the
  // figures of the one before, and React throws that drawing away.
  useLayoutEffect(() => {
    setOwnChoices((choices) => {
      const chosen = choices[chatKey];
      if (!chosen || chosen.figures === figures) return choices;
      if (retryChoice) return { ...choices, [chatKey]: { ...chosen, figures } };
      return isSameChoice(figures?.lastAsked, chosen.choice) ? without(choices, chatKey) : choices;
    });
  }, [chatKey, figures, retryChoice]);

  function choose(choice: Choice, isAsked = false) {
    const chosen = { choice, isAsked, figures };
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

  const shown = own?.choice ?? retryChoice ?? figures?.lastAsked ?? FIRST_CHOICE;
  return { shown, isAsked: own?.isAsked ?? false, choose, moveNewTo, forget };
}

export function isSameChoice(one: Choice | undefined, other: Choice | undefined): boolean {
  return one?.model === other?.model && one?.effort === other?.effort;
}

function without(choices: OwnChoices, chatKey: string): OwnChoices {
  const { [chatKey]: _left, ...others } = choices;
  return others;
}
