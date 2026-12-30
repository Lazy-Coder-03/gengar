import { AlertMark } from './alert-mark.tsx';

type LoginEndedLineProps = {
  isSaidByStatusLine?: boolean; // and an alert would say it twice
};

/** Stands in the place of what could not be done, with the way back in. */
export function LoginEndedLine({ isSaidByStatusLine = false }: LoginEndedLineProps) {
  return (
    <div className="chat-list-failure">
      <p className="chat-list-failure-line" role={isSaidByStatusLine ? undefined : 'alert'}>
        <AlertMark />
        <span>Your login has ended.</span>
      </p>
      <button type="button" className="quiet-button" onClick={() => location.reload()}>
        Log in again
      </button>
    </div>
  );
}
