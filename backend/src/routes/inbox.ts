import type { FastifyPluginAsync } from 'fastify';
import { isInboxTab, loadInbox, markInboxRead, inboxSummary } from '../services/inbox.js';

const inboxRoutes: FastifyPluginAsync = async (fastify) => {
  fastify.get('/inbox/summary', { preHandler: [fastify.authenticate] }, async (request) => {
    return inboxSummary(request.user.userId);
  });

  fastify.get('/inbox', { preHandler: [fastify.authenticate] }, async (request) => {
    return loadInbox(request.user.userId);
  });

  fastify.post('/inbox/read', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const tab = (request.body as { tab?: unknown } | null)?.tab;
    if (!isInboxTab(tab)) return reply.code(400).send({ error: 'Неизвестная вкладка' });
    await markInboxRead(request.user.userId, tab);
    return { ok: true };
  });
};

export default inboxRoutes;
