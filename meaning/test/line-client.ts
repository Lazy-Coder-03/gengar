import { once } from 'node:events';
import { connect, type Socket } from 'node:net';
import { createInterface } from 'node:readline';

export type LineClient = {
  socket: Socket;
  /** A text is sent as it is, and anything else as JSON. */
  send(line: unknown): void;
  /** Undefined when the connection ends before another line comes. */
  nextLine(): Promise<string | undefined>;
  /** The next line, which must be JSON. */
  nextAnswer(): Promise<unknown>;
};

export async function connectTo(path: string): Promise<LineClient> {
  // The end of its own side leaves the client able to read.
  const socket = connect({ path, allowHalfOpen: true });
  await once(socket, 'connect');
  // The server may end the connection at any time, which a test sees as the missing line.
  socket.on('error', () => {});
  const lines = createInterface({ input: socket })[Symbol.asyncIterator]();

  async function nextLine(): Promise<string | undefined> {
    try {
      const { value, done } = await lines.next();
      return done ? undefined : value;
    } catch (error) {
      if (!socket.destroyed) throw error;
      return undefined;
    }
  }
  return {
    socket,
    send: (line) => {
      socket.write(typeof line === 'string' ? line : `${JSON.stringify(line)}\n`);
    },
    nextLine,
    nextAnswer: async () => JSON.parse((await nextLine()) ?? 'null'),
  };
}
