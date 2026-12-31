import { ask, isBoolean, isListOf, isString, isStringOrNull, type Unchecked } from './api.ts';
import type {
  ChatMeeting,
  MeetingApi,
  MeetingPoint,
  MeetingState,
  PointList,
  RefusedPoint,
  SavedPoints,
} from './meeting-types.ts';
import type { Failure } from './types.ts';

export function createMeetingApi(): MeetingApi {
  return {
    readMeeting: () => ask('GET', '/api/meeting', meetingState),
    startMeeting: () => ask('POST', '/api/meeting', idOfChat),
    claimOpening: () => ask('POST', '/api/meeting/opening', idOfChat),
    readChatMeeting: (chatId) => ask('GET', `/api/chats/${chatId}/meeting`, chatMeeting),
    savePoints: (chatId, listId, kept) =>
      ask('POST', `/api/chats/${chatId}/meeting/lists/${listId}/save`, savedPoints, { kept }),
  };
}

function meetingState(text: string): MeetingState {
  const state = JSON.parse(text);
  const { isOpeningDue, unfinishedChatId, wasFinished }: Unchecked<MeetingState> = state;
  if (!isBoolean(isOpeningDue) || !isStringOrNull(unfinishedChatId) || !isBoolean(wasFinished)) {
    throw new Error('The answer does not tell of the meeting');
  }
  return state;
}

function idOfChat(text: string): string {
  const { chatId } = JSON.parse(text);
  if (!isString(chatId)) throw new Error('The answer has no chat');
  return chatId;
}

/** One point that is not as it should be fails the whole answer: a part of a list would mislead. */
function chatMeeting(text: string): ChatMeeting | null {
  const { meeting } = JSON.parse(text);
  if (meeting === null) return null;
  const { isFinished, list }: Unchecked<ChatMeeting> = meeting;
  if (!isBoolean(isFinished) || !(list === null || isPointList(list as Unchecked<PointList>))) {
    throw new Error('The answer has no meeting');
  }
  return meeting;
}

function isPointList(list: Unchecked<PointList>): boolean {
  return isString(list?.id) && isListOf(list.points, isPoint);
}

function isPoint(point: Unchecked<MeetingPoint>): boolean {
  return isReplacedMemory(point) && isListOf(point.replaces, isReplacedMemory);
}

function isReplacedMemory(memory: Unchecked<{ id: string; text: string }>): boolean {
  return isString(memory?.id) && isString(memory.text);
}

function savedPoints(text: string): SavedPoints {
  const saved = JSON.parse(text);
  if (!Number.isInteger(saved.savedCount) || !isBoolean(saved.isRepeat)) {
    throw new Error('The answer does not tell what was saved');
  }
  return saved;
}

/** Which point a save was refused for. Nothing for any other failure. */
export function refusedPointIn(failure: Failure): RefusedPoint | undefined {
  if (failure.kind !== 'refused' || failure.status !== 422) return undefined;
  const { pointId } = (failure.body ?? {}) as { pointId?: unknown };
  return typeof pointId === 'string' ? { pointId, sentence: failure.sentence } : undefined;
}
