import { createContext, useContext } from 'react';
import { AlertMark } from './alert-mark.tsx';

const LOGIN_ENDED = 'Your login has ended.';

/** What a new login would drop. */
export type TextAtRisk = {
  isTyped: boolean; // the correction of a memory, or a setting that is open
  isFormWaiting: boolean; // a form of a loop or a reminder that is laid aside, out of sight
};

/** Asked as the words are drawn. */
export const TextAtRiskNow = createContext<() => TextAtRisk>(() => ({
  isTyped: false,
  isFormWaiting: false,
}));

export function loginEndedWords({ isTyped, isFormWaiting }: TextAtRisk): string {
  const dropped: string[] = [];
  if (isTyped) dropped.push('what you typed');
  // Nothing in sight tells of it, so the sentence names it.
  if (isFormWaiting) dropped.push('the loop or reminder you began');
  if (dropped.length === 0) return LOGIN_ENDED;
  const them = dropped.length === 1 ? 'it' : 'them';
  const wayOut = `To keep ${them}, log in from another tab and come back.`;
  return `${LOGIN_ENDED} Logging in here drops ${dropped.join(' and ')}. ${wayOut}`;
}

type LoginEndedLineProps = {
  isSaidByStatusLine?: boolean; // and an alert would say it twice
};

/** Stands in the place of what could not be done, with the way back in. */
export function LoginEndedLine({ isSaidByStatusLine = false }: LoginEndedLineProps) {
  const textAtRisk = useContext(TextAtRiskNow);
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role={isSaidByStatusLine ? undefined : 'alert'}>
        <AlertMark />
        <span>{loginEndedWords(textAtRisk())}</span>
      </p>
      <button type="button" className="quiet-button" onClick={() => location.reload()}>
        Log in again
      </button>
    </div>
  );
}
