import { useId } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ignoreHeldEnter } from './chat-list-rows.tsx';
import { MemoryText } from './memory-text.tsx';
import { useTakesLong } from './remembered-line.tsx';
import { actsOf, isEnded, isPaused, type ReminderAct, WORDS_OF_ACT } from './reminder-row-acts.ts';
import { NOT_SAVED_BUT_CHANGED, type RowPress } from './reminder-row-presses.ts';
import type { Reminder } from './reminders-types.ts';
import { withCodes } from './shown-characters.ts';
import './reminder-row.css';

// The words can come from a file or from code, and the chat that said so is long past.
const BESIDE_OTHER_TEXT = 'Set beside text that is not yours. Check the words.';
const HOW_TO_CONFIRM = 'If they are right, press Edit and then Save changes.';

type ReminderRowProps = {
  reminder: Reminder;
  isOpen: boolean; // one that is due is open anyway
  isMarked: boolean; // an address led to it
  isEditLaidAside: boolean; // its form, with what was typed
  press?: RowPress;
  onToggle(): void;
  onPress(act: ReminderAct): void;
  onEdit(): void;
};

/** One that has ended has no Edit. */
function besideOtherText(reminder: Reminder): string {
  return isEnded(reminder) ? BESIDE_OTHER_TEXT : `${BESIDE_OTHER_TEXT} ${HOW_TO_CONFIRM}`;
}

/** The words and what is known of a reminder, and what an open one offers. */
export function ReminderRow(props: ReminderRowProps) {
  const { reminder, isOpen, isMarked, press, onToggle, onPress, onEdit } = props;
  const id = useId();
  const isDue = reminder.state === 'due';
  // One that comes once has no repeat.
  const lines = [
    ...linesUnderWords(reminder),
    reminder.madeBesideOtherText ? besideOtherText(reminder) : null,
  ].filter((line) => line !== null);
  const linesIds = lines.map((_, index) => `${id}-line-${index}`);
  const wordsId = `${id}-words`;
  const words = (
    <span id={wordsId} className="reminder-row-words">
      <MemoryText text={reminder.words} />
    </span>
  );
  const notSent = isDue ? whyNotSent(reminder) : undefined;
  return (
    <li
      className="reminder-list-row"
      data-reminder-id={reminder.id}
      data-is-marked={isMarked}
      // The arrival puts the focus there.
      tabIndex={isMarked ? -1 : undefined}
    >
      {isDue ? (
        words
      ) : (
        // It has the build of the link of a memory's row.
        <button
          type="button"
          className="memory-list-link reminder-row-opener"
          aria-expanded={isOpen}
          aria-describedby={linesIds.join(' ')}
          onClick={onToggle}
          onKeyDown={ignoreHeldEnter}
        >
          {words}
        </button>
      )}
      {lines.map((line, index) => (
        <p key={line} id={linesIds[index]} className="reminder-list-line">
          {withWholeDays(line)}
        </p>
      ))}
      {notSent !== undefined && <Failure sentence={notSent} />}
      {press?.state === 'changed' && <Failure sentence={NOT_SAVED_BUT_CHANGED} />}
      {(isDue || isOpen) && (
        <Acts
          reminder={reminder}
          wordsId={wordsId}
          isEditLaidAside={props.isEditLaidAside}
          press={press}
          onPress={onPress}
          onEdit={onEdit}
        />
      )}
    </li>
  );
}

/** The first line has the time, or the repeat of one that has none. */
export function linesUnderWords(reminder: Reminder): (string | null)[] {
  const { state, dueWords, nextWords, repeatWords, snoozedUntilWords, goneOnWords } = reminder;
  switch (state) {
    case 'due':
      return [
        reminder.isLate ? `${dueWords}, sent late` : dueWords,
        repeatWords,
        repeatWords !== null && isPaused(reminder) ? 'Paused' : null,
      ];
    case 'snoozed':
      return [`Snoozed until ${snoozedUntilWords}`];
    case 'coming':
      return [nextWords, repeatWords];
    case 'paused':
      return [repeatWords];
    case 'done':
      return ['Done', `Gone on ${goneOnWords}`];
    case 'deleted':
      return ['Deleted', `Gone on ${goneOnWords}`];
  }
}

/** No line ends between the number of a day and its month. */
export function withWholeDays(line: string): string {
  return line.replace(/(\d) (?=[A-Z])/g, '$1\u00a0');
}

function whyNotSent({ sendResult }: Reminder): string | undefined {
  if (sendResult === 'no_device') return 'No device had notifications on.';
  if (sendResult === 'not_delivered') return 'Its notification could not be delivered.';
  return undefined;
}

function Failure({ sentence }: { sentence: string }) {
  return (
    <p className="chat-list-failure-line reminder-row-failure" role="alert">
      <AlertMark />
      <span>{sentence}</span>
    </p>
  );
}

type ActsProps = Pick<
  ReminderRowProps,
  'reminder' | 'isEditLaidAside' | 'press' | 'onPress' | 'onEdit'
> & {
  wordsId: string;
};

/** The buttons of an open row in parts, each with the failure of its own press under it. */
function Acts(props: ActsProps) {
  const { reminder, isEditLaidAside, wordsId, press, onPress, onEdit } = props;
  const snoozeId = useId();
  const acts = actsOf(reminder);
  const snoozes = acts.includes('done') ? reminder.snoozeLengths : [];
  const pauseOrResume = acts.find((act) => act === 'pause' || act === 'resume');
  const isHeld = press?.state === 'saving';
  const wordOfEdit = isEnded(reminder) ? 'Set again' : 'Edit';

  function button(act: ReminderAct) {
    return (
      <ActButton
        // Resume takes the place of Pause and keeps its focus.
        key={act === 'resume' ? 'pause' : act}
        act={act}
        nameEnd={act === 'done' ? `, ${withCodes(reminder.words)}` : undefined}
        wordsId={wordsId}
        press={press}
        onPress={() => onPress(act)}
      />
    );
  }

  function failureOf(...ofActs: ReminderAct[]) {
    if (press?.state !== 'lost' && press?.state !== 'refused') return null;
    if (!ofActs.includes(press.act)) return null;
    return <Failure sentence={`Not saved. Press ${WORDS_OF_ACT[press.act]} to try again.`} />;
  }

  return (
    <div className="reminder-row-acts">
      {acts.includes('done') && (
        <div>
          {button('done')}
          {failureOf('done')}
        </div>
      )}
      {snoozes.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset is for the fields of a form
        <div role="group" aria-labelledby={snoozeId}>
          <p id={snoozeId} className="reminder-row-label">
            Snooze
          </p>
          <div className="reminder-row-buttons">{snoozes.map(button)}</div>
          {failureOf(...snoozes)}
        </div>
      )}
      <div>
        <div className="reminder-row-buttons">
          <button
            type="button"
            className="reminder-row-act reminder-row-edit quiet-button"
            aria-describedby={wordsId}
            aria-disabled={isHeld}
            onClick={() => {
              if (!isHeld) onEdit();
            }}
            onKeyDown={ignoreHeldEnter}
          >
            {isEditLaidAside ? 'Go on with Edit' : wordOfEdit}
          </button>
          {pauseOrResume && button(pauseOrResume)}
        </div>
        {failureOf('pause', 'resume')}
      </div>
      {acts.includes('delete') && (
        <div className="reminder-row-delete">
          {button('delete')}
          {failureOf('delete')}
        </div>
      )}
    </div>
  );
}

type ActButtonProps = {
  act: ReminderAct;
  nameEnd?: string; // after the word, for a name that says whose button it is
  wordsId: string;
  press?: RowPress;
  onPress(): void;
};

/** While a press in its row waits for the answer, none of the row's buttons takes another. */
function ActButton({ act, nameEnd, wordsId, press, onPress }: ActButtonProps) {
  const isHeld = press?.state === 'saving';
  const isBusy = useTakesLong(isHeld && press.act === act);
  const word = isBusy ? 'Saving' : WORDS_OF_ACT[act];
  return (
    <button
      type="button"
      className={
        act === 'done' ? 'reminder-row-act reminder-row-done' : 'reminder-row-act quiet-button'
      }
      aria-label={nameEnd && `${word}${nameEnd}`}
      aria-describedby={nameEnd ? undefined : wordsId}
      aria-disabled={isHeld}
      data-busy={isBusy || undefined}
      data-word={WORDS_OF_ACT[act]}
      onClick={() => {
        if (!isHeld) onPress();
      }}
      onKeyDown={ignoreHeldEnter}
    >
      {word}
    </button>
  );
}
