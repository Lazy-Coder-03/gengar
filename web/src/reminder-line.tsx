import { type MouseEvent, useId } from 'react';
import { Label, Sentence } from './remembered-line.tsx';
import type { ReminderOfStep, Said } from './reminder-line-answer.ts';
import { withWholeDays } from './reminder-row.tsx';
import { withCodes } from './shown-characters.ts';
import './reminder-line.css';

const WORDS_OF_ACT = {
  set: 'Reminder set:',
  changed: 'Reminder changed:',
  deleted: 'Reminder deleted:',
};

const WORDS_NOT_SHOWN =
  'Words not shown here. They were set in a chat with text that is not yours.';

type ReminderLineProps = {
  reminder: ReminderOfStep;
  // Opens one reminder within the page, or all of them. Without it the browser follows the link.
  onOpen?(reminderId?: string): void;
};

/** Says what a step did to a reminder, from the stored answer of its tool and not from the reply. */
export function ReminderLine({ reminder, onOpen }: ReminderLineProps) {
  const wordsId = useId();

  function open(event: MouseEvent, reminderId?: string) {
    // A press with a modifier key asks the browser for a new tab or window.
    if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (reminderId === undefined) onOpen();
    else onOpen(reminderId);
  }

  if (reminder === 'cut off') {
    return (
      <div className="remembered-line reminder-line">
        <div className="remembered-line-words remembered-line-said">
          <p className="reminder-line-cut-off">
            This was cut off. Check{' '}
            <a href="/reminders" onClick={(event) => open(event)}>
              Reminders
            </a>
            .
          </p>
        </div>
      </div>
    );
  }

  const { act, id, words, time, repeat, isPaused, before, besideOtherText } = reminder;
  return (
    <div className="remembered-line reminder-line">
      <div className="remembered-line-words remembered-line-said">
        <Sentence>
          <Label>{WORDS_OF_ACT[act]}</Label>{' '}
          <span id={wordsId} className="remembered-line-in-text-color">
            {words === undefined ? WORDS_NOT_SHOWN : <Words words={words} />}
          </span>
        </Sentence>
        <Sentence isInTextColor>
          <span className="reminder-line-time">{isPaused ? 'Paused' : withWholeDays(time)}</span>
        </Sentence>
        {repeat !== null && <Sentence isInTextColor>{withWholeDays(repeat)}</Sentence>}
        {isPaused && (
          <Sentence isInTextColor>
            It was paused, and comes again after Resume under Reminders.
          </Sentence>
        )}
        {before && <Before before={before} words={words} />}
        {besideOtherText && (
          <Sentence isInTextColor>
            This chat also holds text that is not yours. Check the words and the time.
          </Sentence>
        )}
      </div>
      <a
        className="remembered-line-text-button reminder-line-link"
        href={`/reminders/${id}`}
        aria-describedby={wordsId}
        onClick={(event) => open(event, id)}
      >
        Show reminder
      </a>
    </div>
  );
}

/** The old words only where they are shown, and others than now. */
function Before({ before, words }: { before: Said; words: string | undefined }) {
  const times = withWholeDays([before.time, before.repeat].filter(Boolean).join(', '));
  if (before.words === undefined || before.words === words) {
    return (
      <Sentence>
        <Label>Before:</Label> {times}
      </Sentence>
    );
  }
  return (
    <>
      <Sentence>
        <Label>Before:</Label> <Words words={before.words} />
      </Sentence>
      {/* Apart from the words, whose marks could cover it. */}
      <Sentence>{times}</Sentence>
    </>
  );
}

function Words({ words }: { words: string }) {
  return <bdi translate="no">{withCodes(words)}</bdi>;
}
