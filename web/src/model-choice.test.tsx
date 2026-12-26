import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { type ChatFigures, chatFiguresFrom } from './chat-figures.ts';
import {
  choiceWords,
  EFFORTS,
  FIRST_CHOICE,
  MODELS,
  modelName,
  tokensReadAgain,
  useModelChoice,
} from './model-choice.ts';
import type { Choice } from './types.ts';

const sonnet: Choice = { model: 'sonnet', effort: 'medium' };
const opus: Choice = { model: 'opus', effort: 'high' };
const haiku: Choice = { model: 'haiku', effort: 'low' };

/** What a new read of a chat tells, whose newest reply was asked of this. */
function figuresOf(lastAsked: Choice | undefined): ChatFigures {
  return { ...chatFiguresFrom([]), lastAsked };
}

type Given = {
  chatKey: string;
  figures: ChatFigures | undefined;
  retryChoice?: Choice | undefined;
};

function openPage(given: Given) {
  const view = renderHook(
    (props: Given) => useModelChoice(props.chatKey, props.figures, props.retryChoice),
    { initialProps: given },
  );
  return {
    get now() {
      return view.result.current;
    },
    show: (next: Given) => view.rerender(next),
    choose: (choice: Choice, isAsked?: boolean) =>
      act(() => view.result.current.choose(choice, isAsked)),
    moveNewTo: (chatId: string) => act(() => view.result.current.moveNewTo(chatId)),
    keepShown: () => act(() => view.result.current.keepShown()),
    forget: (chatId: string) => act(() => view.result.current.forget(chatId)),
  };
}

test('the words of every model and effort', () => {
  expect(MODELS.map(modelName)).toEqual(['Sonnet', 'Opus', 'Haiku', 'Fable']);
  expect(EFFORTS.map((effort) => choiceWords({ model: 'opus', effort }))).toEqual([
    'Opus, low',
    'Opus, medium',
    'Opus, high',
    'Opus, xhigh',
    'Opus, max',
  ]);
  expect(choiceWords(FIRST_CHOICE)).toBe('Sonnet, medium');
});

test('a chat starts from what its last reply was asked of, and else from the first choice', () => {
  const page = openPage({ chatKey: '7', figures: undefined });
  expect(page.now).toMatchObject({ shown: FIRST_CHOICE, isAsked: false });
  page.show({ chatKey: '7', figures: figuresOf(undefined) });
  expect(page.now.shown).toEqual(FIRST_CHOICE);
  page.show({ chatKey: '7', figures: figuresOf(opus) });
  expect(page.now.shown).toEqual(opus);
});

test('each chat keeps its own choice', () => {
  const seven = { chatKey: '7', figures: figuresOf(sonnet) };
  const eight = { chatKey: '8', figures: figuresOf(sonnet) };
  const page = openPage(seven);
  page.choose(opus, true);
  expect(page.now).toMatchObject({ shown: opus, isAsked: true });

  page.show(eight);
  expect(page.now).toMatchObject({ shown: sonnet, isAsked: false });
  page.choose(haiku);
  expect(page.now).toMatchObject({ shown: haiku, isAsked: false });

  page.show({ ...seven, figures: undefined });
  expect(page.now).toMatchObject({ shown: opus, isAsked: true });
  // A later choice was not asked about.
  page.choose(haiku);
  expect(page.now.isAsked).toBe(false);
});

test('words that come back show their choice', () => {
  const figures = figuresOf(sonnet);
  const page = openPage({ chatKey: '7', figures });
  page.show({ chatKey: '7', figures, retryChoice: opus });
  expect(page.now).toMatchObject({ shown: opus, isAsked: false });
  page.show({ chatKey: '7', figures });
  expect(page.now.shown).toEqual(sonnet);

  // What the owner chose since the press comes first.
  page.show({ chatKey: '7', figures, retryChoice: opus });
  page.choose(haiku, true);
  expect(page.now).toMatchObject({ shown: haiku, isAsked: true });
});

test('typing through a tried text keeps the chosen model', () => {
  const figures = figuresOf(sonnet);
  const page = openPage({ chatKey: '7', figures });
  page.choose(haiku);
  page.show({ chatKey: '7', figures, retryChoice: opus });
  expect(page.now.shown).toEqual(haiku);
  page.show({ chatKey: '7', figures });
  expect(page.now.shown).toEqual(haiku);
});

test('a choice made over words that came back outlasts the reads until they are sent', () => {
  const page = openPage({ chatKey: '7', figures: figuresOf(sonnet), retryChoice: opus });
  page.choose(sonnet);
  const readMeanwhile = figuresOf(sonnet);
  page.show({ chatKey: '7', figures: readMeanwhile, retryChoice: opus });
  expect(page.now.shown).toEqual(sonnet);

  // The words go again with Opus, and the choice counts from the next message.
  page.show({ chatKey: '7', figures: readMeanwhile });
  page.show({ chatKey: '7', figures: figuresOf(opus) });
  expect(page.now.shown).toEqual(sonnet);
  page.show({ chatKey: '7', figures: figuresOf(sonnet) });
  page.show({ chatKey: '7', figures: figuresOf(haiku) });
  expect(page.now.shown).toEqual(haiku);
});

test('a choice made while the message is on its way outlasts its lost answer', () => {
  const beforeSend = figuresOf(sonnet);
  const page = openPage({ chatKey: '7', figures: beforeSend });
  page.choose(opus);
  page.choose(sonnet);
  page.show({ chatKey: '7', figures: beforeSend, retryChoice: opus });
  expect(page.now.shown).toEqual(sonnet);
  const readMeanwhile = figuresOf(sonnet);
  page.show({ chatKey: '7', figures: readMeanwhile, retryChoice: opus });
  page.show({ chatKey: '7', figures: readMeanwhile });
  page.show({ chatKey: '7', figures: figuresOf(opus) });
  expect(page.now.shown).toEqual(sonnet);
});

test('a choice that was sent gives way to a later reply from another device', () => {
  const page = openPage({ chatKey: '7', figures: figuresOf(sonnet) });
  page.choose(opus, true);
  // A read that shows other replies leaves the choice as it is.
  page.show({ chatKey: '7', figures: figuresOf({ model: 'opus', effort: 'low' }) });
  expect(page.now.shown).toEqual(opus);
  page.show({ chatKey: '7', figures: figuresOf({ model: 'sonnet', effort: 'high' }) });
  expect(page.now).toMatchObject({ shown: opus, isAsked: true });

  page.show({ chatKey: '7', figures: figuresOf({ ...opus }) });
  expect(page.now).toMatchObject({ shown: opus, isAsked: false });
  page.show({ chatKey: '7', figures: figuresOf(haiku) });
  expect(page.now.shown).toEqual(haiku);
});

test('chosen back during a reply, it is still there after the read', () => {
  const beforeReply = figuresOf(sonnet);
  const page = openPage({ chatKey: '7', figures: beforeReply });
  page.choose(opus);
  // The Opus message is sent, and the chat is read again only when its reply has ended.
  page.choose(sonnet);
  page.show({ chatKey: '7', figures: beforeReply });
  page.show({ chatKey: '7', figures: figuresOf(opus) });
  expect(page.now.shown).toEqual(sonnet);
});

test('a chat come back to without a new read keeps what was chosen back', () => {
  const beforeReply = figuresOf(sonnet);
  const page = openPage({ chatKey: '7', figures: beforeReply });
  page.choose(opus);
  page.choose(sonnet);
  page.show({ chatKey: '8', figures: figuresOf(haiku) });
  page.show({ chatKey: '7', figures: beforeReply });
  page.show({ chatKey: '7', figures: figuresOf(opus) });
  expect(page.now.shown).toEqual(sonnet);
});

test("a read of one chat leaves another chat's choice alone", () => {
  const page = openPage({ chatKey: '7', figures: figuresOf(sonnet) });
  page.choose(opus);
  page.show({ chatKey: '8', figures: figuresOf(opus) });
  page.show({ chatKey: '7', figures: figuresOf(sonnet) });
  expect(page.now.shown).toEqual(opus);
});

test("the new chat's choice goes with the chat it makes", () => {
  const nothing = figuresOf(undefined);
  const page = openPage({ chatKey: 'new', figures: nothing });
  page.choose(opus, true);
  page.moveNewTo('9');
  expect(page.now).toMatchObject({ shown: FIRST_CHOICE, isAsked: false });
  page.show({ chatKey: '9', figures: nothing });
  expect(page.now).toMatchObject({ shown: opus, isAsked: true });

  // A new chat without a choice of its own takes none from the chat it makes.
  page.moveNewTo('9');
  expect(page.now.shown).toEqual(opus);
});

test.each([
  { first: 'new', later: '9' },
  { first: '9', later: 'new' },
])('of two own choices the later one stays, made in $later', ({ first, later }) => {
  const nothing = figuresOf(undefined);
  const page = openPage({ chatKey: first, figures: nothing });
  page.choose(opus);
  page.show({ chatKey: later, figures: nothing });
  page.choose(haiku);
  page.moveNewTo('9');
  page.show({ chatKey: '9', figures: nothing });
  expect(page.now.shown).toEqual(haiku);
  page.show({ chatKey: 'new', figures: nothing });
  expect(page.now.shown).toEqual(FIRST_CHOICE);
});

test('the choice of words that go again is kept, and is no later choice', () => {
  const nothing = figuresOf(undefined);
  const page = openPage({ chatKey: '9', figures: nothing });
  page.choose(haiku);
  page.show({ chatKey: 'new', figures: nothing, retryChoice: opus });
  page.keepShown();
  page.show({ chatKey: 'new', figures: nothing });
  expect(page.now.shown).toEqual(opus);
  page.moveNewTo('9');
  page.show({ chatKey: '9', figures: nothing });
  expect(page.now.shown).toEqual(haiku);
  // One that the owner made stays as it was.
  page.keepShown();
  expect(page.now.shown).toEqual(haiku);
});

test('a chat that is forgotten has no choice of its own', () => {
  const page = openPage({ chatKey: '7', figures: figuresOf(sonnet) });
  page.choose(opus);
  page.forget('8');
  expect(page.now.shown).toEqual(opus);
  page.forget('7');
  expect(page.now.shown).toEqual(sonnet);
});

/** A chat whose model holds this many tokens of it. */
function figuresWith(tokens: number, heldModel: ChatFigures['heldModel'] = 'sonnet'): ChatFigures {
  const contextUse = { tokens, limitTokens: 200_000, parts: [] };
  return { ...chatFiguresFrom([]), holdsNothing: false, heldModel, contextUse };
}

test('asked from 50,000 tokens', () => {
  expect(tokensReadAgain(figuresWith(49_999), undefined, 'opus')).toBeUndefined();
  expect(tokensReadAgain(figuresWith(50_000), undefined, 'opus')).toBe(50_000);
  expect(tokensReadAgain(figuresWith(84_210), undefined, 'haiku')).toBe(84_210);
});

test('never for the held model, a cleared chat or an unknown use', () => {
  const figures = figuresWith(84_000);
  expect(tokensReadAgain(figures, undefined, 'sonnet')).toBeUndefined();
  expect(tokensReadAgain({ ...figures, holdsNothing: true }, undefined, 'opus')).toBeUndefined();
  expect(tokensReadAgain({ ...figures, contextUse: undefined }, undefined, 'opus')).toBeUndefined();
  expect(tokensReadAgain({ ...figures, heldModel: undefined }, undefined, 'opus')).toBeUndefined();
  expect(tokensReadAgain(chatFiguresFrom([]), undefined, 'opus')).toBeUndefined();
  expect(tokensReadAgain(undefined, undefined, 'opus')).toBeUndefined();
});

test('the reply just sent counts before the held model', () => {
  const figures = figuresWith(84_000, 'sonnet');
  expect(tokensReadAgain(figures, opus, 'opus')).toBeUndefined();
  expect(tokensReadAgain(figures, opus, 'sonnet')).toBe(84_000);
  expect(tokensReadAgain({ ...figures, heldModel: undefined }, opus, 'sonnet')).toBe(84_000);
});
