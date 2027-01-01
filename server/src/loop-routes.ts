import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { LoopMoney } from './loop-money.ts';
import type { LoopRuns } from './loop-runs.ts';
import type { LoopViews, ViewRefusal } from './loop-views.ts';
import type { Loop, LoopRefusal, Loops, LoopWish } from './loops.ts';
import { errorKind, type Replies } from './replies.ts';
import type { Store } from './store.ts';

const idPattern = { type: 'string', pattern: '^[0-9]{1,18}$' };
const loopSchema = { type: 'object', properties: { id: idPattern } };
const runSchema = { type: 'object', properties: { id: idPattern, runId: idPattern } };

const placeSchema = {
  type: 'object',
  additionalProperties: false,
  properties: { before: idPattern },
};

// `null` is a request without a body.
const noBodySchema = { type: ['object', 'null'], additionalProperties: false };

// Only the types. What a text or a number may be, the store says with a sentence for each.
const whenSchema = {
  type: 'object',
  oneOf: [
    {
      required: ['kind', 'minutes'],
      additionalProperties: false,
      properties: { kind: { const: 'interval' }, minutes: { type: 'number' } },
    },
    {
      required: ['kind', 'timeOfDay', 'repeat'],
      additionalProperties: false,
      properties: {
        kind: { const: 'times' },
        timeOfDay: { type: 'string' },
        repeat: { type: 'string' },
        weekDays: { type: 'array', items: { type: 'number' } },
        monthDay: { type: 'number' },
      },
    },
    {
      required: ['kind'],
      additionalProperties: false,
      properties: { kind: { const: 'self' } },
    },
  ],
};

const wishMembers = {
  name: { type: 'string' },
  task: { type: 'string' },
  when: whenSchema,
  model: { type: 'string' },
  monthLimitUsd: { type: 'number' },
  lastDay: { type: 'string' },
};

const wishSchema = {
  type: 'object',
  required: Object.keys(wishMembers),
  additionalProperties: false,
  properties: wishMembers,
};

const makeSchema = {
  ...wishSchema,
  required: ['createId', ...wishSchema.required],
  properties: {
    ...wishMembers,
    createId: {
      type: 'string',
      pattern: '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$',
    },
  },
};

const changeSchema = {
  ...wishSchema,
  required: ['version', ...wishSchema.required],
  properties: { ...wishMembers, version: { type: 'integer' } },
};

const limitSchema = {
  type: 'object',
  required: ['usd'],
  additionalProperties: false,
  properties: { usd: { type: 'number' } },
};

const WISH_MEMBERS =
  'texts for name, task, model and lastDay, a number for monthLimitUsd, and a when of { kind: "interval", minutes }, { kind: "times", timeOfDay, repeat, weekDays?, monthDay? } or { kind: "self" }';
const NOT_A_LOOP = `A loop must be { createId, name, task, when, model, monthLimitUsd, lastDay }: a createId that is a UUID, ${WISH_MEMBERS}`;
const NOT_A_CHANGE = `A change must be { version, name, task, when, model, monthLimitUsd, lastDay }: the version of the loop as it was read, ${WISH_MEMBERS}`;
const NOT_SET_AGAIN = `To set a loop again takes { name, task, when, model, monthLimitUsd, lastDay }: ${WISH_MEMBERS}`;
const NOT_A_LIMIT = 'A limit for all loops must be { usd }: a number of dollars';
const NOT_A_PLACE = 'The runs are read from the newest, or with ?before= and the id of a run';
const NO_BODY = 'This request takes no body';

// What Postgres answers for a statement that ran over its time limit.
const STATEMENT_ENDED = '57014';

const REFUSAL_CODES: Record<(LoopRefusal | ViewRefusal)['refused'], number> = {
  unknown_loop: 404,
  unknown_run: 404,
  wrong_field: 400,
  not_possible: 409,
  changed_meanwhile: 409,
};

type OfLoop = { Params: { id: string } };
type OfRun = { Params: { id: string; runId: string } };

export type LoopParts = {
  loops: Loops;
  views: LoopViews;
  money: Pick<LoopMoney, 'setAllLimit'>;
  runs: Pick<LoopRuns, 'stop' | 'endWithLoop'>;
};

/**
 * The only way to set a limit of a loop, and to confirm words that were set beside text of others.
 * Errors go to the handler of the group that these routes are added to.
 */
export function addLoopRoutes(
  routes: FastifyInstance,
  {
    loops,
    views,
    money,
    runs,
    denyCommand,
    stopReply,
  }: LoopParts & { denyCommand: Store['denyCommand']; stopReply: Replies['stop'] },
) {
  /** Answers an act with the loop as the page shows it after that. */
  async function sendLoop(outcome: Loop | LoopRefusal, reply: FastifyReply) {
    if ('refused' in outcome) return sendRefusal(outcome, reply);
    const loop = await views.one(outcome.id);
    return 'refused' in loop ? sendRefusal(loop, reply) : reply.send({ loop });
  }

  /** The owner wants no more of the run, also when the stop could not be stored. */
  async function stopReplyOf(loopId: string, runId: string): Promise<boolean> {
    const replyId = await views.runningReply(loopId, runId);
    return replyId !== undefined && (await stopReply(replyId));
  }

  const onLoop = {
    schema: { params: loopSchema, body: noBodySchema },
    errorHandler: refuseWrong('body', NO_BODY),
  };
  const onRun = {
    schema: { params: runSchema, body: noBodySchema },
    errorHandler: refuseWrong('body', NO_BODY),
  };

  routes.get('/api/loops', { errorHandler: refuseSlowRead }, () => views.list());

  routes.post<{ Body: LoopWish & { createId: string } }>(
    '/api/loops',
    { schema: { body: makeSchema }, errorHandler: refuseWrong('body', NOT_A_LOOP) },
    async (request, reply) => {
      const outcome = await loops.make(request.body);
      if ('refused' in outcome) return sendRefusal(outcome, reply);
      return sendLoop(outcome.loop, reply.code(outcome.isNew ? 201 : 200));
    },
  );

  routes.put<{ Body: { usd: number } }>(
    '/api/loops/limit',
    { schema: { body: limitSchema }, errorHandler: refuseWrong('body', NOT_A_LIMIT) },
    async (request, reply) => {
      const outcome = await money.setAllLimit(request.body.usd);
      if ('refused' in outcome) return sendRefusal(outcome, reply);
      return reply.code(204).send();
    },
  );

  routes.get<OfLoop>(
    '/api/loops/:id',
    { schema: { params: loopSchema }, errorHandler: refuseSlowRead },
    async (request, reply) => {
      const loop = await views.one(request.params.id);
      return 'refused' in loop ? sendRefusal(loop, reply) : { loop };
    },
  );

  routes.put<OfLoop & { Body: LoopWish & { version: number } }>(
    '/api/loops/:id',
    {
      schema: { params: loopSchema, body: changeSchema },
      errorHandler: refuseWrong('body', NOT_A_CHANGE),
    },
    async (request, reply) => sendLoop(await loops.change(request.params.id, request.body), reply),
  );

  routes.delete<OfLoop>('/api/loops/:id', onLoop, async (request, reply) => {
    const outcome = await loops.delete(request.params.id);
    // Once the delete is stored, so that no run can start after this.
    if (!('refused' in outcome)) await runs.endWithLoop(outcome.id);
    return sendLoop(outcome, reply);
  });

  routes.post<OfLoop>('/api/loops/:id/pause', onLoop, async (request, reply) =>
    sendLoop(await loops.pause(request.params.id), reply),
  );

  routes.post<OfLoop>('/api/loops/:id/resume', onLoop, async (request, reply) =>
    sendLoop(await loops.resume(request.params.id), reply),
  );

  routes.post<OfLoop & { Body: LoopWish }>(
    '/api/loops/:id/set-again',
    {
      schema: { params: loopSchema, body: wishSchema },
      errorHandler: refuseWrong('body', NOT_SET_AGAIN),
    },
    async (request, reply) =>
      sendLoop(await loops.setAgain(request.params.id, request.body), reply),
  );

  routes.get<OfLoop & { Querystring: { before?: string } }>(
    '/api/loops/:id/runs',
    {
      schema: { params: loopSchema, querystring: placeSchema },
      errorHandler(error, request, reply) {
        if (error.code === STATEMENT_ENDED) return refuseSlowRead(error, request, reply);
        return refuseWrong('querystring', NOT_A_PLACE)(error, request, reply);
      },
    },
    async (request, reply) => {
      const list = await views.runs(request.params.id, request.query.before);
      return 'refused' in list ? sendRefusal(list, reply) : list;
    },
  );

  routes.get<OfRun>(
    '/api/loops/:id/runs/:runId',
    { schema: { params: runSchema }, errorHandler: refuseSlowRead },
    async (request, reply) => {
      const run = await views.run(request.params.id, request.params.runId);
      return 'refused' in run ? sendRefusal(run, reply) : run;
    },
  );

  routes.post<OfRun>('/api/loops/:id/runs/:runId/stop', onRun, async (request, reply) => {
    const { id, runId } = request.params;
    try {
      const run = await views.run(id, runId);
      if ('refused' in run) return sendRefusal(run, reply);
      if (await runs.stop(run.chatId, denyCommand)) return reply.code(204).send();
    } catch (error) {
      if (!(await stopReplyOf(id, runId))) throw error;
      console.error(`A run was stopped though the store failed (${errorKind(error)})`);
      return reply.code(204).send();
    }
    // It has ended, or it waits for the answer to a command.
    return reply.code(409).send({ error: 'This run is not running.' });
  });

  routes.post<OfRun>('/api/loops/:id/runs/:runId/read', onRun, async (request, reply) => {
    const refusal = await views.markRead(request.params.id, request.params.runId);
    return refusal ? sendRefusal(refusal, reply) : reply.code(204).send();
  });
}

function sendRefusal({ refused, sentence }: LoopRefusal | ViewRefusal, reply: FastifyReply) {
  return reply.code(REFUSAL_CODES[refused]).send({ error: sentence });
}

function refuseSlowRead(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
  // Goes on to the handler of the group.
  if (error.code !== STATEMENT_ENDED) throw error;
  console.error(`A read of the loops took too long (${errorKind(error)})`);
  return reply.code(503).send({ error: 'The loops could not be read in time' });
}

function refuseWrong(part: 'body' | 'querystring', sentence: string) {
  return (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.validationContext === part) return reply.code(400).send({ error: sentence });
    // Goes on to the handler of the group.
    throw error;
  };
}
