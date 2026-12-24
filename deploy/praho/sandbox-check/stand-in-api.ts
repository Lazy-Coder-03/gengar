// Stands in for the Messages API, so a command can be run through the Agent SDK without a real key.
// It asks for the Bash call in the folder's call.json, and stores what the command gave in result.txt.
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';

type Block = { type: string; text?: string; content?: string | Block[] };
type MessagesRequest = {
  model: string;
  stream?: boolean;
  tools?: { name: string }[];
  messages: { role: string; content: string | Block[] }[];
};

const folder = process.argv[2] ?? '';
if (folder === '') throw new Error('Usage: node stand-in-api.ts <folder>');

function textOf(content: string | Block[] | undefined): string {
  if (content === undefined) return '';
  if (typeof content === 'string') return content;
  return content.map((block) => block.text ?? '').join('\n');
}

function toolResult(request: MessagesRequest): Block | undefined {
  const content = request.messages.findLast((message) => message.role === 'user')?.content;
  if (content === undefined || typeof content === 'string') return undefined;
  return content.find((block) => block.type === 'tool_result');
}

function sendStream(
  response: ServerResponse,
  model: string,
  start: object,
  delta: object,
  stopReason: string,
) {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const send = (type: string, data: object) =>
    response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  send('message_start', {
    message: {
      id: 'msg_1',
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    },
  });
  send('content_block_start', { index: 0, content_block: start });
  send('content_block_delta', { index: 0, delta });
  send('content_block_stop', { index: 0 });
  send('message_delta', {
    delta: { stop_reason: stopReason, stop_sequence: null },
    usage: { output_tokens: 1 },
  });
  send('message_stop', {});
  response.end();
}

function answer(request: MessagesRequest, response: ServerResponse) {
  const result = toolResult(request);
  if (result !== undefined) {
    writeFileSync(join(folder, 'result.txt'), textOf(result.content));
    const text = { type: 'text_delta', text: 'Done' };
    sendStream(response, request.model, { type: 'text', text: '' }, text, 'end_turn');
    return;
  }
  const call = readFileSync(join(folder, 'call.json'), 'utf8');
  const start = { type: 'tool_use', id: 'toolu_1', name: 'Bash', input: {} };
  const input = { type: 'input_json_delta', partial_json: call };
  sendStream(response, request.model, start, input, 'tool_use');
}

const server = createServer(async (request, response) => {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk);
  const path = request.url?.split('?')[0];
  if (request.method !== 'POST' || path !== '/v1/messages') {
    response.writeHead(404).end('{}');
    return;
  }
  const body: MessagesRequest = JSON.parse(Buffer.concat(chunks).toString());
  // Only the agent's own turn is scripted. Any other request would mean the check misses something.
  if (!body.stream || !body.tools?.some((tool) => tool.name === 'Bash')) {
    console.error(`Not scripted: a request to ${body.model} without the Bash tool or a stream`);
    response.writeHead(400).end('{}');
    return;
  }
  answer(body, response);
});

server.listen(0, '127.0.0.1', () => console.log((server.address() as AddressInfo).port));
