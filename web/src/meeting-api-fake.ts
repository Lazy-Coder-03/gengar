import { vi } from 'vitest';
import type { MeetingApi, MeetingPoint } from './meeting-types.ts';
import type { Answer } from './types.ts';

export function meetingPoint(id: string, text: string, replacedTexts: string[] = []): MeetingPoint {
  const replaces = replacedTexts.map((replaced, index) => ({
    id: `${id}${index}`,
    text: replaced,
  }));
  return { id, text, replaces };
}

/** What the server says of a meeting's chat, with the points of its open list or without one. */
export function chatMeeting(
  points: MeetingPoint[] | null,
  listId = '1',
): Awaited<ReturnType<MeetingApi['readChatMeeting']>> {
  const list = points && { id: listId, points };
  return { ok: true, value: { isFinished: false, list } };
}

const notDue: Answer<never> = {
  ok: false,
  failure: {
    kind: 'refused',
    status: 409,
    sentence: 'The first meeting does not open by itself now',
  },
};

/** The server without a meeting, until the test says what it answers. */
export function createMeetingApiFake() {
  return {
    readMeeting: vi.fn<MeetingApi['readMeeting']>(async () => ({
      ok: true,
      value: { isOpeningDue: false, unfinishedChatId: null, wasFinished: false },
    })),
    startMeeting: vi.fn<MeetingApi['startMeeting']>(async () => ({ ok: true, value: '40' })),
    claimOpening: vi.fn<MeetingApi['claimOpening']>(async () => notDue),
    readChatMeeting: vi.fn<MeetingApi['readChatMeeting']>(async () => ({ ok: true, value: null })),
    savePoints: vi.fn<MeetingApi['savePoints']>(async (_chatId, _listId, kept) => ({
      ok: true,
      value: { savedCount: kept.length, isRepeat: false },
    })),
  };
}
