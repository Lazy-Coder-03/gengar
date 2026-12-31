import { createContext, useContext } from 'react';
import { AlertMark } from './alert-mark.tsx';

const LOGIN_ENDED = 'Your login has ended.';
const LOGIN_ENDED_OVER_TEXT = `${LOGIN_ENDED} Logging in here drops the correction you typed. To keep it, log in from another tab and come back.`;

/** Whether the page holds a typed text that is not saved, asked as the words are drawn. */
export const HoldsTypedText = createContext<() => boolean>(() => false);

export function loginEndedWords(holdsTypedText: boolean) {
  return holdsTypedText ? LOGIN_ENDED_OVER_TEXT : LOGIN_ENDED;
}

type LoginEndedLineProps = {
  isSaidByStatusLine?: boolean; // and an alert would say it twice
};

/** Stands in the place of what could not be done, with the way back in. */
export function LoginEndedLine({ isSaidByStatusLine = false }: LoginEndedLineProps) {
  const holdsTypedText = useContext(HoldsTypedText);
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role={isSaidByStatusLine ? undefined : 'alert'}>
        <AlertMark />
        <span>{loginEndedWords(holdsTypedText())}</span>
      </p>
      <button type="button" className="quiet-button" onClick={() => location.reload()}>
        Log in again
      </button>
    </div>
  );
}
