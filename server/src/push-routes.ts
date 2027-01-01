import type { FastifyError, FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { DeviceRefusal, PushDevices } from './push-devices.ts';

// Only the types. What an address and the keys may be, the store of the devices says.
const deviceSchema = {
  type: 'object',
  required: ['endpoint', 'keys'],
  additionalProperties: false,
  properties: {
    endpoint: { type: 'string' },
    keys: {
      type: 'object',
      required: ['p256dh', 'auth'],
      additionalProperties: false,
      properties: { p256dh: { type: 'string' }, auth: { type: 'string' } },
    },
  },
};

const endpointSchema = {
  type: 'object',
  required: ['endpoint'],
  additionalProperties: false,
  // Postgres refuses NUL characters in text.
  properties: { endpoint: { type: 'string', pattern: '^[^\\u0000]*$' } },
};

// A browser that gets no notifications has no address. One that is given must be one all the same, so
// that a mistake never turns off the device that asks.
const othersSchema = { ...endpointSchema, required: [] };

const hideWordsSchema = {
  type: 'object',
  required: ['hideWords'],
  additionalProperties: false,
  properties: { hideWords: { type: 'boolean' } },
};

const NOT_A_DEVICE =
  'A device must be { endpoint, keys: { p256dh, auth } }: texts, as the browser gave them';
const NOT_AN_ENDPOINT =
  'The body must be { endpoint }: the address of this device, as the browser gave it';
const NOT_A_CHOICE = 'The choice must be { hideWords }: true or false';

const REFUSAL_CODES: Record<DeviceRefusal['refused'], number> = {
  wrong_field: 400,
  not_possible: 409,
};

type DeviceBody = { endpoint: string; keys: { p256dh: string; auth: string } };

/** Errors go to the handler of the group that these routes are added to. */
export function addPushRoutes(routes: FastifyInstance, devices: PushDevices) {
  routes.get('/api/push', () => devices.settings());

  routes.put<{ Body: DeviceBody }>(
    '/api/push/device',
    { schema: { body: deviceSchema }, errorHandler: refuseBody(NOT_A_DEVICE) },
    async (request, reply) => {
      const { endpoint, keys } = request.body;
      const refusal = await devices.turnOn({ endpoint, ...keys });
      if (refusal === undefined) return reply.code(204).send();
      return reply.code(REFUSAL_CODES[refusal.refused]).send({ error: refusal.sentence });
    },
  );

  routes.delete<{ Body: { endpoint: string } }>(
    '/api/push/device',
    { schema: { body: endpointSchema }, errorHandler: refuseBody(NOT_AN_ENDPOINT) },
    async (request, reply) => {
      await devices.turnOff(request.body.endpoint);
      return reply.code(204).send();
    },
  );

  routes.post<{ Body: { endpoint?: string } }>(
    '/api/push/others-off',
    { schema: { body: othersSchema }, errorHandler: refuseBody(NOT_AN_ENDPOINT) },
    async (request, reply) => {
      const { endpoint } = request.body;
      if (endpoint === undefined) await devices.turnOffAll();
      else await devices.turnOffOthers(endpoint);
      return reply.code(204).send();
    },
  );

  routes.put<{ Body: { hideWords: boolean } }>(
    '/api/push/hide-words',
    { schema: { body: hideWordsSchema }, errorHandler: refuseBody(NOT_A_CHOICE) },
    async (request, reply) => {
      await devices.setHideWords(request.body.hideWords);
      return reply.code(204).send();
    },
  );
}

function refuseBody(sentence: string) {
  return (error: FastifyError, _request: FastifyRequest, reply: FastifyReply) => {
    if (error.validationContext === 'body') return reply.code(400).send({ error: sentence });
    // Goes on to the handler of the group.
    throw error;
  };
}
