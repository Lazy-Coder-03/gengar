import type { Answer } from './types.ts';

export type MeetingState = {
  isOpeningDue: boolean; // the first meeting is to open by itself, once
  unfinishedChatId: string | null;
  wasFinished: boolean; // a chat of a finished meeting is still there
};

/** What Gengar proposes to remember. Nothing of it is saved yet. */
export type MeetingPoint = {
  id: string; // stays the same in a new list while the text does
  text: string;
  replaces: { id: string; text: string }[]; // the current memories it would take the place of
};

export type PointList = { id: string; points: MeetingPoint[] };

export type ChatMeeting = {
  isFinished: boolean;
  list: PointList | null; // null when there is none, or it was saved
};

export type SavedPoints = {
  savedCount: number;
  isRepeat: boolean; // it was saved before, and the count is of then
};

/** A list that was saved here, for the line that takes its place. */
export type SavedList = SavedPoints & { listId: string; keptCount: number };

/** The first point for which the server refused a save. */
export type RefusedPoint = { pointId: string; sentence: string };

export type MeetingApi = {
  readMeeting(): Promise<Answer<MeetingState>>;
  // Both give the chat's id.
  startMeeting(): Promise<Answer<string>>;
  claimOpening(): Promise<Answer<string>>;
  readChatMeeting(chatId: string): Promise<Answer<ChatMeeting | null>>; // null for any other chat
  savePoints(chatId: string, listId: string, kept: string[]): Promise<Answer<SavedPoints>>;
};
