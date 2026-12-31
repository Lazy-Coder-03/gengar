import type { FastifyInstance } from 'fastify';
import type { Credit } from './credit.ts';
import type { MeetingLists } from './meeting-lists.ts';
import type { Meetings } from './meetings.ts';
import { ChatNotFoundError } from './store.ts';

const idSchema = {
  type: 'object',
  properties: { id: { type: 'string', pattern: '^[0-9]{1,18}$' } },
};

/** Errors go to the handler of the group that these routes are added to. */
export function addMeetingRoutes(
  routes: FastifyInstance,
  {
    meetings,
    meetingLists,
    credit,
    whyAgentCannotSend,
    isDevelopmentMode,
  }: {
    meetings: Meetings;
    /** Without it no meeting has a list. */
    meetingLists?: Pick<MeetingLists, 'current'>;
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
}
