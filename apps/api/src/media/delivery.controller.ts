import { Controller, Get, Inject, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { MediaDeliveryService, type DeliveryRequest } from './delivery.route.js';
import { MEDIA_DEPENDENCIES } from './media.tokens.js';
import type { MediaDependencies } from './ports.js';

// The first two segments are constrained so that `/admin/api/…`, `/env/api/…` and
// `/storefront/api/…` never fall through to this route: a token is ten letters or digits and a
// type is one of i, o, v, x.
const ROUTE = '/:token([0-9A-Za-z]{10})/:type([iovx])/:asset/:rev/*';

/**
 * The public media host (F09 §8.5). Not an operation: it serves bytes, is authenticated by the
 * path token and the URL signature, and has to be cacheable at the edge (04 §8 rule 1 names the
 * health probes as the other exception).
 */
@Controller()
export class MediaDeliveryController {
  readonly #service: MediaDeliveryService;

  constructor(@Inject(MEDIA_DEPENDENCIES) deps: MediaDependencies) {
    this.#service = new MediaDeliveryService(deps);
  }

  /** Fastify exposes a HEAD route for every GET one; the service tells them apart by the method. */
  @Get(ROUTE)
  get(@Req() request: FastifyRequest, @Res() reply: FastifyReply): Promise<void> {
    return this.#send(request.method === 'HEAD' ? 'HEAD' : 'GET', request, reply);
  }

  async #send(method: 'GET' | 'HEAD', request: FastifyRequest, reply: FastifyReply): Promise<void> {
    const url = new URL(request.url, 'http://media.invalid');
    const query: DeliveryRequest['query'] = {};
    for (const [key, value] of url.searchParams) query[key] = value;
    const response = await this.#service.serve({
      method,
      path: url.pathname,
      query,
      headers: request.headers,
    });
    void reply.status(response.status).headers(response.headers);
    await reply.send(response.body);
  }
}
