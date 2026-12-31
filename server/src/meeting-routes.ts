import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { Credit } from './credit.ts';
import type { MeetingLists } from './meeting-lists.ts';
import type { MeetingSaving, SavingRefusal } from './meeting-saving.ts';
import type { Meetings } from './meetings.ts';
import { ChatNotFoundError } from './store.ts';

const idPattern = { type: 'string', pattern: '^[0-9]{1,18}$' };
const idSchema = { type: 'object', properties: { id: idPattern } };
const listSchema = { type: 'object', properties: { id: idPattern, listId: idPattern } };

const saveSchema = {
  type: 'object',
  required: ['kept'],
  additionalProperties: false,
  properties: { kept: { type: 'array', items: { type: 'string' } } },
};

const NOT_A_SAVE = 'A save must be { kept }: a list of the ids of the points to keep';

const SAVING_REFUSAL_CODES: Record<SavingRefusal['refused'], number> = {
  no_meeting: 404,
  no_list: 404,
  unknown_point: 400,
  reply_runs: 409,
  newer_list: 409,
  point: 422,
};

/** Errors go to the handler of the group that these routes are added to. */
export function addMeetingRoutes(
  routes: FastifyInstance,
  {
    meetings,
    meetingLists,
    meetingSaving,
    credit,
    whyAgentCannotSend,
    isDevelopmentMode,
  }: {
    meetings: Meetings;
    /** Without it no meeting has a list. */
    meetingLists?: Pick<MeetingLists, 'current'>;
    /** Without it the route that saves a list does not exist. */
    meetingSaving?: MeetingSaving;
    credit: Pick<Credit, 'whyUsedUp'>;
    whyAgentCannotSend: () => string | undefined;
    /** The first meeting then never opens by itself. */
    isDevelopmentMode?: boolean;
  },
) {
  /** Whether the owner's answers in a meeting that opens by itself would get a reply. */
  async function canReply(): Promise<boolean> {
    if (isDevelopmentMode || whyAgentCannotSend() !== undefined) return false;
    return (await credit.whyUsedUp()) === undefined;
  }

  routes.get('/api/meeting', async () => {
    const { wasOpened, unfinishedChatId, wasFinished } = await meetings.read();
    const isOpeningDue = !wasOpened && (await canReply());
    return { isOpeningDue, unfinishedChatId, wasFinished };
  });

  routes.post('/api/meeting', async () => ({ chatId: await meetings.start(new Date()) }));

  routes.post('/api/meeting/opening', async (_request, reply) => {
    const chatId = (await canReply()) ? await meetings.claimOpening(new Date()) : undefined;
    if (chatId === undefined) {
      return reply.code(409).send({ error: 'The first meeting does not open by itself now' });
    }
    return { chatId };
  });

  routes.get<{ Params: { id: string } }>(
    '/api/chats/:id/meeting',
    { schema: { params: idSchema } },
    async (request) => {
      const { id } = request.params;
      const chat = await meetings.readChat(id);
      if (!chat) throw new ChatNotFoundError(`Chat ${id} does not exist`);
      if (!chat.meeting) return { meeting: null };
      const list = meetingLists ? await meetingLists.current(id) : null;
      return { meeting: { ...chat.meeting, list } };
    },
  );

  if (!meetingSaving) return;
  routes.post<{ Params: { id: string; listId: string }; Body: { kept: string[] } }>(
    '/api/chats/:id/meeting/lists/:listId/save',
    { schema: { params: listSchema, body: saveSchema }, errorHandler: sendSaveError },
    async (request, reply) => {
      const { id, listId } = request.params;
      const saved = await meetingSaving.save(id, listId, request.body.kept, new Date());
      if (!('refused' in saved)) return saved;
      const { refused, sentence, pointId } = saved;
      return reply.code(SAVING_REFUSAL_CODES[refused]).send({ error: sentence, pointId });
    },
  );
}

function sendSaveError(error: FastifyError, _request: FastifyRequest, reply: FastifyReply) {
  if (error.validationContext === 'body') return reply.code(400).send({ error: NOT_A_SAVE });
  // Goes on to the handler of the group.
  throw error;
}
