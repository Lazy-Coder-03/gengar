import { type MouseEvent, useId } from 'react';
import type { LoopBefore, LoopOfStep } from './loop-line-answer.ts';
import { Label, Sentence } from './remembered-line.tsx';
import { withWholeDays } from './reminder-row.tsx';
import { withCodes } from './shown-characters.ts';
import './reminder-line.css';
import './loop-line.css';

const WORDS_OF_KIND = {
  made: 'Loop made:',
  changed: 'Loop changed:',
  deleted: 'Loop deleted:',
};

const WORDS_NOT_SHOWN =
  'Words not shown here. They were set in a chat with text that is not yours.';

type LoopLineProps = {
  loop: LoopOfStep;
  // Opens one loop within the page, or all of them. Without it the browser follows the link.
  onOpen?(loopId?: string): void;
};

/** Says what a step did to a loop, from the stored answer of its tool and not from the reply. */
export function LoopLine({ loop, onOpen }: LoopLineProps) {
  const nameId = useId();

  function open(event: MouseEvent, loopId?: string) {
    // A press with a modifier key asks the browser for a new tab or window.
    if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (loopId === undefined) onOpen();
    else onOpen(loopId);
  }

  if (loop === 'cut off') {
    return (
      <div className="remembered-line reminder-line loop-line">
        <div className="remembered-line-words remembered-line-said">
          <p className="reminder-line-cut-off">
            This was cut off. Check{' '}
            <a href="/loops" onClick={(event) => open(event)}>
              Loops
            </a>
            .
          </p>
        </div>
      </div>
    );
  }

  const { kind, id, name, whenLine, runLine, isPaused, limitsLine, task, before, goneLine } = loop;
  const isMadePaused = kind === 'made' && isPaused;
  const isChangedPaused = kind === 'changed' && isPaused;
  return (
    <div className="remembered-line reminder-line loop-line">
      <div className="remembered-line-words remembered-line-said">
        <Sentence>
          <Label>{WORDS_OF_KIND[kind]}</Label>{' '}
          <span id={nameId} className="remembered-line-in-text-color">
            {name === undefined ? WORDS_NOT_SHOWN : <Words words={name} />}
          </span>
        </Sentence>
        {isMadePaused && <BoldLine>Paused</BoldLine>}
        <BoldLine>{whenLine}</BoldLine>
        {/* Over the task, since a line of that could say the opposite under it. */}
        {isMadePaused && (
          <Sentence isInTextColor>
            This chat also holds text that is not yours. Read the task, then press Resume under
            Loops.
          </Sentence>
        )}
        {isChangedPaused && (
          <>
            <BoldLine>Paused</BoldLine>
            <Sentence isInTextColor>
              It was paused, and runs again after Resume under Loops.
            </Sentence>
          </>
        )}
        {runLine !== undefined && <Sentence isInTextColor>{withWholeDays(runLine)}</Sentence>}
        {limitsLine !== undefined && <Sentence isInTextColor>{withWholeDays(limitsLine)}</Sentence>}
        {goneLine !== undefined && <Sentence isInTextColor>{withWholeDays(goneLine)}</Sentence>}
        {task !== undefined && (
          <Sentence>
            <span className="loop-line-task">
              <Label>Task:</Label>{' '}
              <span className="remembered-line-in-text-color">
                <Words words={task} />
              </span>
            </span>
          </Sentence>
        )}
        {before && <Before before={before} />}
      </div>
      <a
        className="remembered-line-text-button reminder-line-link"
        href={`/loops/${id}`}
        aria-describedby={nameId}
        onClick={(event) => open(event, id)}
      >
        Show loop
      </a>
    </div>
  );
}

/** What can be wrong unseen. */
function BoldLine({ children }: { children: string }) {
  return (
    <Sentence isInTextColor>
      <span className="reminder-line-time">{children}</span>
    </Sentence>
  );
}

/** Each in a sentence of its own, since marks in the words could cover what stands beside them. */
function Before({ before: { name, whenLine, task } }: { before: LoopBefore }) {
  const label = <Label>Before:</Label>;
  const isWhenFirst = name === undefined;
  const isTaskFirst = isWhenFirst && whenLine === undefined;
  return (
    <>
      {name !== undefined && (
        <Sentence>
          {label} <Words words={name} />
        </Sentence>
      )}
      {whenLine !== undefined && (
        <Sentence>
          {isWhenFirst && <>{label} </>}
          {whenLine}
        </Sentence>
      )}
      {task !== undefined && (
        <Sentence>
          <span className="loop-line-task">
            {isTaskFirst && <>{label} </>}
            <Words words={task} />
          </span>
        </Sentence>
      )}
    </>
  );
}

function Words({ words }: { words: string }) {
  return <bdi translate="no">{withCodes(words)}</bdi>;
}
