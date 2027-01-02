import type { MouseEvent } from 'react';
import { AlertMark } from './alert-mark.tsx';
import type { LoopRow as Row } from './loops-types.ts';
import { MemoryText } from './memory-text.tsx';
import './loop-row.css';

type LoopRowProps = { loop: Row; onOpen(loopId: string): void };

/** One loop of the list, the whole row a link to its page. */
export function LoopRow({ loop, onOpen }: LoopRowProps) {
  const { id, name, state, pauseReason, stateLine, pausedLine, lastLine, costLine } = loop;
  const nameId = `loop-row-${id}-name`;
  const stateId = `loop-row-${id}-state`;
  const pausedId = `loop-row-${id}-paused`;
  const lastId = `loop-row-${id}-last`;
  const costId = `loop-row-${id}-cost`;
  // A command that waits needs an answer, and three failed runs in a row stopped the loop.
  const isDanger = state === 'waiting' || (state === 'paused' && pauseReason === 'failures');
  const describedBy = [
    stateId,
    pausedLine !== null && pausedId,
    lastLine !== null && lastId,
    costId,
  ];

  function open(event: MouseEvent) {
    // These ask the browser itself for a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    onOpen(id);
  }

  return (
    <a
      className="loop-row"
      href={`/loops/${id}`}
      aria-labelledby={nameId}
      aria-describedby={describedBy.filter(Boolean).join(' ')}
      onClick={open}
    >
      <span id={nameId} className="loop-row-name">
        <MemoryText text={name} />
      </span>
      <span id={stateId} className="loop-row-state" data-danger={isDanger || undefined}>
        {isDanger && <AlertMark />}
        <span>{stateLine}</span>
      </span>
      {pausedLine !== null && (
        <span id={pausedId} className="loop-row-paused">
          {pausedLine}
        </span>
      )}
      {/* Of a run that said something, these are the agent's words. */}
      {lastLine !== null && (
        <span
          id={lastId}
          className="loop-row-last"
          data-unread={loop.isLastLineUnread || undefined}
        >
          <MemoryText text={lastLine} />
        </span>
      )}
      <span id={costId} className="loop-row-cost">
        {costLine}
      </span>
    </a>
  );
}
