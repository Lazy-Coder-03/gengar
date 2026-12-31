import { type MouseEvent, useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertMark } from './alert-mark.tsx';
import { ChatDialog } from './chat-dialog.tsx';
import { LoginEndedLine } from './login-ended-line.tsx';
import type { ExportProblem, MemoriesApi } from './memories-types.ts';
import { isPressTooSoonAfter } from './press-pause.ts';
import { useTakesLong } from './remembered-line.tsx';
import './ledge-sheet.css';
import './export-sheet.css';

const FAILED = 'The file was not made. Press Make the file to try again.';
const TOO_MUCH =
  'The file was not made: there is too much for one zip. Leave the replaced ones out.';
const MAKING = 'Making the file';

type Step =
  | { kind: 'choosing'; problem?: ExportProblem }
  | { kind: 'making' }
  // The browser keeps the bytes for the address until that is freed.
  | { kind: 'made'; address: string; name: string };

type ExportSheetProps = {
  open: boolean;
  api: Pick<MemoriesApi, 'exportMemories'>;
  onClose(): void;
  // Where the focus goes when what had it before is gone.
  focusAfterClose(): HTMLElement | null;
};

/** Makes a zip of all memories on request, and has it only while it is open. */
export function ExportSheet({ open, api, onClose, focusAfterClose }: ExportSheetProps) {
  const sentencesId = useId();
  // Each opening starts anew, and what was closed stays as it is while it moves out.
  const [opening, setOpening] = useState({ open, count: 0 });
  if (opening.open !== open) setOpening({ open, count: opening.count + (open ? 1 : 0) });

  return (
    <ChatDialog
      open={open}
      label="Export as md"
      describedBy={sentencesId}
      className="ledge-sheet export-sheet"
      focusAfterClose={focusAfterClose}
      onClose={onClose}
    >
      {opening.count > 0 && (
        <>
          <h2 className="ledge-sheet-heading">Export as md</h2>
          <p id={sentencesId}>
            All your memories in one zip, with a Markdown file for each topic and an index. It is a
            copy to read and keep. Gengar never reads it back.
          </p>
          <OneExport key={opening.count} open={open} api={api} onClose={onClose} />
        </>
      )}
    </ChatDialog>
  );
}

function OneExport({ open, api, onClose }: Omit<ExportSheetProps, 'focusAfterClose'>) {
  const [withReplaced, setWithReplaced] = useState(false);
  const [step, setStep] = useState<Step>({ kind: 'choosing' });
  const [savedAddress, setSavedAddress] = useState<string>();
  const isMaking = step.kind === 'making';
  const isLoginEnded = step.kind === 'choosing' && step.problem === 'login-ended';
  const takesLong = useTakesLong(isMaking);
  const stepAtRef = useRef(Number.NEGATIVE_INFINITY);
  const makeRef = useRef<HTMLButtonElement>(null);
  const saveRef = useRef<HTMLAnchorElement>(null);
  const outcomeRef = useRef<HTMLDivElement>(null);
  // Its abort ends the request, or frees the file that came of it.
  const exportRef = useRef<AbortController>(undefined);

  // At once as the sheet closes or its page is left.
  useLayoutEffect(() => {
    if (!open) return;
    return () => exportRef.current?.abort();
  }, [open]);

  // The button and the link take each other's place, and the focus can go with the one that leaves.
  useLayoutEffect(() => {
    stepAtRef.current = performance.now();
    const hasOutcome = step.kind === 'made' || (step.kind === 'choosing' && step.problem);
    const sheet = outcomeRef.current?.closest('dialog');
    // Where the sheet scrolls, it can come behind the buttons, which stay in sight.
    if (hasOutcome && sheet) sheet.scrollTop = sheet.scrollHeight;
    if (document.activeElement !== document.body) return;
    const act = step.kind === 'made' ? saveRef.current : makeRef.current;
    act?.focus();
  }, [step]);

  async function make() {
    if (isMaking || isPressTooSoonAfter(stepAtRef.current)) return;
    const thisExport = new AbortController();
    exportRef.current = thisExport;
    setStep({ kind: 'making' });
    const answer = await api.exportMemories(withReplaced, thisExport.signal);
    if (thisExport.signal.aborted) return;
    if ('problem' in answer) {
      setStep({ kind: 'choosing', problem: answer.problem });
      return;
    }
    const address = URL.createObjectURL(answer.zip.bytes);
    thisExport.signal.addEventListener('abort', () => URL.revokeObjectURL(address));
    setStep({ kind: 'made', address, name: answer.zip.name });
  }

  function choose(isChosen: boolean) {
    if (isMaking) return;
    setWithReplaced(isChosen);
    if (step.kind !== 'made') return;
    // It was made for the other choice.
    exportRef.current?.abort();
    setStep({ kind: 'choosing' });
  }

  function save(event: MouseEvent, address: string) {
    if (isPressTooSoonAfter(stepAtRef.current)) event.preventDefault();
    else setSavedAddress(address);
  }

  return (
    <>
      <label className="export-sheet-choice" data-is-still={isMaking}>
        {/* Not `disabled`, which would drop the focus. */}
        <input
          type="checkbox"
          checked={withReplaced}
          aria-disabled={isMaking}
          onChange={(event) => choose(event.target.checked)}
        />
        Also the memories that were replaced
      </label>
      {/* Also there when it is empty, so that a screen reader hears what comes into it. */}
      <div ref={outcomeRef} className="export-sheet-outcome" role="status">
        {takesLong && <span className="visually-hidden">{MAKING}</span>}
        {step.kind === 'choosing' && step.problem && (
          <Problem problem={step.problem} withReplaced={withReplaced} />
        )}
        {step.kind === 'made' && <Made isSaved={step.address === savedAddress} />}
      </div>
      <div className="export-sheet-acts">
        <button type="button" className="quiet-button" onClick={onClose}>
          Close
        </button>
        {step.kind === 'made' ? (
          <a
            ref={saveRef}
            className="export-sheet-act"
            href={step.address}
            download={step.name}
            onClick={(event) => save(event, step.address)}
          >
            Save the file
          </a>
        ) : (
          <button
            ref={makeRef}
            type="button"
            // Log in again is the way on then.
            className={`export-sheet-act ${isLoginEnded ? 'quiet-button' : ''}`.trim()}
            aria-disabled={isMaking}
            onClick={make}
          >
            {takesLong ? MAKING : 'Make the file'}
          </button>
        )}
      </div>
    </>
  );
}

/** The browser does not tell whether it kept the file, only that it was given it. */
function Made({ isSaved }: { isSaved: boolean }) {
  const [words, more] = isSaved
    ? ['Your browser has it.', 'Look for it in the downloads. You can close this.']
    : ['The file is ready.', 'It stays on no server. Close throws this one away.'];
  return (
    <>
      <p>{words}</p>
      <p className="export-sheet-muted">{more}</p>
    </>
  );
}

type ProblemProps = { problem: ExportProblem; withReplaced: boolean };

function Problem({ problem, withReplaced }: ProblemProps) {
  if (problem === 'login-ended') return <LoginEndedLine isSaidByStatusLine />;
  return (
    <p className="chat-list-failure-line">
      <AlertMark />
      <span>{problem === 'too-much' && withReplaced ? TOO_MUCH : FAILED}</span>
    </p>
  );
}
