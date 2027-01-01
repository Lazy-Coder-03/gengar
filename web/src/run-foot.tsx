import { useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { focusMessageList } from './archived-notice.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import { withCodes } from './shown-characters.ts';
import type { Answer, Failure } from './types.ts';
import './run-foot.css';

type RunFootProps = {
  // Missing until it was read.
  loopName: string | undefined;
  // The last reply of the run. Missing until one has begun.
  replyId: string | undefined;
  onStop(): Promise<Answer<undefined>>;
};

/** What stands in the place of the message box while a run goes on. */
export function RunFoot({ loopName, replyId, onStop }: RunFootProps) {
  // Also after the answer, until the page knows how the run ended and takes the foot away.
  const [pressedFor, setPressedFor] = useState<{ replyId: string | undefined }>();
  // A run that goes on with another reply, as after Allow on another device, can be stopped anew.
  const isStopping =
    pressedFor !== undefined &&
    (pressedFor.replyId === undefined || pressedFor.replyId === replyId);
  const [failure, setFailure] = useState<string>();
  const takesLong = useTakesLong(isStopping);
  const appearedAt = useRef(Number.NEGATIVE_INFINITY);
  useLayoutEffect(() => {
    appearedAt.current = performance.now();
  }, []);

  async function stop() {
    // It can come under a finger that has just pressed Allow.
    if (isStopping || isPressTooSoonAfter(appearedAt.current)) return;
    setPressedFor({ replyId });
    setFailure(undefined);
    const answer = await onStop();
    if (answer.ok) return;
    setPressedFor(undefined);
    setFailure(whyNotStopped(answer.failure));
  }

  const word = takesLong ? 'Stopping' : 'Stop';
  return (
    <div className="run-foot">
      <div className="run-foot-column">
        {failure !== undefined && (
          <p className="run-foot-failure" role="alert">
            <AlertMark />
            <span>{failure}</span>
          </p>
        )}
        <button
          ref={passFocusToList}
          type="button"
          className="run-foot-stop"
          aria-disabled={isStopping}
          onClick={stop}
        >
          <span aria-hidden="true">{word}</span>
          <span className="visually-hidden">
            {word}
            {loopName !== undefined && (
              <>
                , <bdi translate="no">{withCodes(loopName)}</bdi>
              </>
            )}
          </span>
        </button>
      </div>
    </div>
  );
}

/** The list says it when the login has ended. */
function whyNotStopped(failure: Failure): string | undefined {
  if (failure.kind === 'login-ended') return undefined;
  if (failure.kind === 'no-connection') {
    return 'Not stopped: no connection to the server. Press Stop to try again.';
  }
  return `Not stopped. ${failure.sentence.replace(/\.$/, '')}.`;
}

/** The foot goes with the button that has the focus. */
function passFocusToList(button: HTMLButtonElement) {
  // React runs what this returns while the button is still in the page.
  return () => {
    if (document.activeElement !== button) return;
    focusMessageList(button.matches(':focus-visible'));
  };
}
