import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatFigures } from './chat-figures.ts';
import type { Choice, Effort, Model } from './types.ts';

export const FIRST_CHOICE: Choice = { model: 'sonnet', effort: 'medium' };
export const MODELS: Model[] = ['sonnet', 'opus', 'haiku', 'fable'];
export const EFFORTS: Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

const NEW_CHAT = 'new';
// Below this another model costs too little to ask about. `docs/decisions.md` has the prices.
const ASKED_FROM_TOKENS = 50_000;

// What the owner chose for the next message of a chat.
type OwnChoice = {
  choice: Choice;
  // The owner agreed that its model reads the whole chat again, for the next message alone.
  isAsked: boolean;
  // The chat's last read at the choice, or a later one made while a tried text stood in the box.
  // Only a read after it can end the choice.
  figures: ChatFigures | undefined;
  // Counts up with each choice of the owner. Zero for one that was only kept.
  order: number;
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
 * How many tokens of the chat `model` would have to read again at full price, where they are enough
 * to ask about first. `replyChoice` is of the last reply sent from this page that `figures` do not
 * show yet: on its way, running, or ended with the chat not read since.
 */
export function tokensReadAgain(
  figures: ChatFigures | undefined,
  replyChoice: Choice | undefined,
  model: Model,
): number | undefined {
  if (!figures?.contextUse || figures.holdsNothing) return undefined;
  const heldModel = replyChoice?.model ?? figures.heldModel;
  if (heldModel === undefined || heldModel === model) return undefined;
  const { tokens } = figures.contextUse;
  return tokens >= ASKED_FROM_TOKENS ? tokens : undefined;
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
  const choicesMade = useRef(0);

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
    choicesMade.current += 1;
    const chosen = { choice, isAsked, figures, order: choicesMade.current };
    setOwnChoices((choices) => ({ ...choices, [chatKey]: chosen }));
  }

  /** Ends the owner's yes to this model in that chat, open or not. */
  function endAnswer(spentIn: string, model: Model) {
    setOwnChoices((choices) => {
      const chosen = choices[spentIn];
      if (!chosen?.isAsked || chosen.choice.model !== model) return choices;
      return { ...choices, [spentIn]: { ...chosen, isAsked: false } };
    });
  }

  /** For words that go again: the control goes on to name what it showed while they stood in the box. */
  function keepShown() {
    const kept = { choice: shown, isAsked: false, figures, order: 0 };
    setOwnChoices((choices) => (choices[chatKey] ? choices : { ...choices, [chatKey]: kept }));
  }

  /** For the chat that the new chat's first message makes. A later choice made there stays. */
  function moveNewTo(chatId: string) {
    setOwnChoices((choices) => {
      const ofNewChat = choices[NEW_CHAT];
      if (!ofNewChat) return choices;
      const others = without(choices, NEW_CHAT);
      const ofMadeChat = choices[chatId];
      if (ofMadeChat && ofMadeChat.order > ofNewChat.order) return others;
      return { ...others, [chatId]: ofNewChat };
    });
  }

  function forget(chatId: string) {
    setOwnChoices((choices) => without(choices, chatId));
  }

  const shown = own?.choice ?? retryChoice ?? figures?.lastAsked ?? FIRST_CHOICE;
  return { shown, isAsked: own?.isAsked ?? false, choose, endAnswer, keepShown, moveNewTo, forget };
}

export function isSameChoice(one: Choice | undefined, other: Choice | undefined): boolean {
  return one?.model === other?.model && one?.effort === other?.effort;
}

function without(choices: OwnChoices, chatKey: string): OwnChoices {
  const { [chatKey]: _left, ...others } = choices;
  return others;
}
