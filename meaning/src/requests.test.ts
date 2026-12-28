import { afterEach, expect, test, vi } from 'vitest';
import { answerTo } from './requests.ts';

const embed = async (text: string) => [text.length, text.charCodeAt(0)];
const stays = () => false;
const answerToRequest = (request: unknown) => answerTo(JSON.stringify(request), embed, stays);

afterEach(() => vi.restoreAllMocks());

test('puts the word for its use in front of each text and keeps their order', async () => {
  const embedded: string[] = [];
  const remember = async (text: string) => [embedded.push(text)];
  const texts = ['green bicycle', 'নীল পাহাড়'];

  const query = JSON.stringify({ id: 7, as: 'query', texts });
  expect(await answerTo(query, remember, stays)).toEqual({ id: 7, vectors: [[1], [2]] });
  const passage = JSON.stringify({ id: 'a', as: 'passage', texts: ['tea'] });
  expect(await answerTo(passage, remember, stays)).toEqual({ id: 'a', vectors: [[3]] });
  expect(embedded).toEqual(['query: green bicycle', 'query: নীল পাহাড়', 'passage: tea']);
});

test('takes 32 texts and refuses a 33rd', async () => {
  const answer = await answerToRequest({ id: 1, as: 'query', texts: Array(32).fill('a') });
  expect(answer).toEqual({ id: 1, vectors: Array(32).fill([8, 113]) });
  expect(await answerToRequest({ id: 1, as: 'query', texts: Array(33).fill('a') })).toEqual({
    id: 1,
    error: 'texts must hold at most 32 texts',
  });
});

test.each(['a', '🚲'])('takes 2,000 times %s and refuses one more', async (character) => {
  const longest = character.repeat(2_000);
  const taken = await answerToRequest({ id: 1, as: 'query', texts: [longest] });
  expect(taken).toHaveProperty('vectors');
  expect(await answerToRequest({ id: 1, as: 'query', texts: ['b', longest + character] })).toEqual({
    id: 1,
    error: 'A text must have at most 2000 characters',
  });
});

test.each(['', 'hello', '{"id":1', '[]', 'null', '3'])('refuses the line %j', async (line) => {
  expect(await answerTo(line, embed, stays)).toEqual({
    id: null,
    error: 'The line must be one JSON object',
  });
});

test.each([undefined, null, {}, true, 'a'.repeat(101)])('refuses the id %j', async (id) => {
  expect(await answerToRequest({ id, as: 'query', texts: [] })).toEqual({
    id: null,
    error: 'id must be a number or a text of at most 100 characters',
  });
});

test.each([undefined, 'other', 'constructor'])('refuses the use %j', async (as) => {
  expect(await answerToRequest({ id: 1, as, texts: ['a'] })).toEqual({
    id: 1,
    error: 'as must be query or passage',
  });
});

test.each([undefined, 'a', { length: 1 }, ['a', 1]])('refuses the texts %j', async (texts) => {
  expect(await answerToRequest({ id: 1, as: 'query', texts })).toEqual({
    id: 1,
    error: 'texts must be a list of texts',
  });
});

test('a failing model gives an error, and the log does not hold the text', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const failing = async (text: string) => {
    throw new RangeError(`no room for ${text}`);
  };
  const line = JSON.stringify({ id: 1, as: 'query', texts: ['green bicycle'] });
  expect(await answerTo(line, failing, stays)).toEqual({ id: 1, error: 'The model failed' });
  expect(logged.mock.calls).toEqual([['The model failed (RangeError)']]);
});
