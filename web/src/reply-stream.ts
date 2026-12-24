import type { Api, OpenReplyStream, ReplyEnd } from './types.ts';

const WAITS_MILLISECONDS = [1_000, 2_000, 4_000, 8_000];
const LONGEST_WAIT_MILLISECONDS = 15_000;
// A shorter time without a connection is not worth a word on the page.
const UNMENTIONED_MILLISECONDS = 2_000;
const LONGEST_OPENING_MILLISECONDS = 20_000;

/** Opens the event stream of a reply, and keeps it going until the reply ends or it is closed. */
export function createReplyStreams({ checkLogin }: Pick<Api, 'checkLogin'>): OpenReplyStream {
  return (replyId, afterEventNumber, listener) => {
    let source: EventSource | undefined;
    let lastNumber = afterEventNumber;
    let triesWithoutProgress = 0;
    let isClosed = false;
    let isReportedLost = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    let openingTimer: ReturnType<typeof setTimeout> | undefined;
    // Set for as long as there is no connection.
    let lostTimer: ReturnType<typeof setTimeout> | undefined;

    function connect() {
      clearTimeout(retryTimer);
      clearTimeout(openingTimer);
      source?.close();
      countTimeWithoutConnection();
      source = new EventSource(`/api/replies/${replyId}/events?after=${lastNumber}`);
      source.addEventListener('open', handleOpen);
      source.addEventListener('text', handleText);
      source.addEventListener('tool_call_started', handleToolCall);
      source.addEventListener('tool_call_finished', handleToolCall);
      source.addEventListener('command_waiting', handleCommandWaiting);
      source.addEventListener('finished', handleFinished);
      source.addEventListener('error', handleDrop);
      // A network that loses everything silently gives no `error` for minutes.
      openingTimer = setTimeout(handleDrop, LONGEST_OPENING_MILLISECONDS);
    }

    function countTimeWithoutConnection() {
      lostTimer ??= setTimeout(() => {
        isReportedLost = true;
        listener.onConnection(false);
      }, UNMENTIONED_MILLISECONDS);
    }

    function handleOpen() {
      clearTimeout(openingTimer);
      clearTimeout(lostTimer);
      lostTimer = undefined;
      if (!isReportedLost) return;
      isReportedLost = false;
      listener.onConnection(true);
    }

    /** Returns false for an event that came before. */
    function takeNumber(event: MessageEvent<string>): boolean {
      const number = Number(event.lastEventId);
      if (number <= lastNumber) return false;
      lastNumber = number;
      // Opening alone is no progress: a server that cannot read the events opens and ends.
      triesWithoutProgress = 0;
      return true;
    }

    function handleText(event: MessageEvent<string>) {
      if (!takeNumber(event)) return;
      listener.onText(JSON.parse(event.data).text);
    }

    function handleToolCall(event: MessageEvent<string>) {
      if (!takeNumber(event)) return;
      listener.onToolCall(JSON.parse(event.data));
    }

    function handleCommandWaiting(event: MessageEvent<string>) {
      if (!takeNumber(event)) return;
      listener.onCommandWaiting(JSON.parse(event.data).commandId);
    }

    function handleFinished(event: MessageEvent<string>) {
      close();
      const end: Omit<ReplyEnd, 'saved'> = JSON.parse(event.data);
      // An end that could not be saved has no number, and shows the last one again or none.
      listener.onFinished({ ...end, saved: Number(event.lastEventId) > lastNumber });
    }

    function handleDrop() {
      clearTimeout(openingTimer);
      // Left open, the browser would also connect again by itself.
      source?.close();
      countTimeWithoutConnection();
      retryTimer = setTimeout(
        connect,
        WAITS_MILLISECONDS[triesWithoutProgress] ?? LONGEST_WAIT_MILLISECONDS,
      );
      triesWithoutProgress += 1;
      stopIfLoginEnded();
    }

    // A refused stream does not say why, so another request finds out.
    async function stopIfLoginEnded() {
      const answer = await checkLogin();
      const isOpenAgain = source?.readyState === EventSource.OPEN;
      if (isClosed || isOpenAgain) return;
      if (answer.ok || answer.failure.kind !== 'login-ended') return;
      close();
      listener.onLoginEnded();
    }

    // A phone that slept or changed networks can leave a dead stream that still looks open.
    function connectAtOnce() {
      triesWithoutProgress = 0;
      connect();
    }

    function handleVisibility() {
      if (document.visibilityState === 'visible') connectAtOnce();
    }

    function close() {
      isClosed = true;
      source?.close();
      clearTimeout(retryTimer);
      clearTimeout(openingTimer);
      clearTimeout(lostTimer);
      document.removeEventListener('visibilitychange', handleVisibility);
      window.removeEventListener('online', connectAtOnce);
    }

    document.addEventListener('visibilitychange', handleVisibility);
    window.addEventListener('online', connectAtOnce);
    connect();
    return close;
  };
}
