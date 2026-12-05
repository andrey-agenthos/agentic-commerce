import { ApiError, toErrorBody, type ErrorBody } from '@commerce/contracts';
import { Catch, HttpException, type ArgumentsHost, type ExceptionFilter } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

/** Renders the `message` of an error envelope in the language of the request (BR-F26-24). */
export interface ErrorLocalizer {
  localize(body: ErrorBody, acceptLanguage: string | undefined): Promise<ErrorBody>;
}

type Classified = { error: ApiError; internal: boolean };

function statusCodeOf(exception: unknown): number | undefined {
  if (exception instanceof HttpException) return exception.getStatus();
  if (typeof exception === 'object' && exception !== null && 'statusCode' in exception) {
    const status = exception.statusCode;
    return typeof status === 'number' ? status : undefined;
  }
  return undefined;
}

/**
 * Maps anything thrown while serving a request to the error envelope (9.3.1): ApiErrors as they
 * are, framework and Fastify errors by status (body too large, media type, malformed JSON, no
 * route), everything else to INTERNAL without its message. Only `internal` ones are logged as errors.
 */
export function classify(exception: unknown): Classified {
  if (exception instanceof ApiError) return { error: exception, internal: false };
  const status = statusCodeOf(exception);
  const fastifyCode =
    typeof exception === 'object' && exception !== null && 'code' in exception
      ? String(exception.code)
      : undefined;
  switch (status) {
    case 400:
      return {
        error: new ApiError(
          {
            code: 'INVALID',
            details: { reason: 'malformed_request', source: fastifyCode ?? null },
          },
          { status: 400, cause: exception },
        ),
        internal: false,
      };
    case 401:
      return { error: new ApiError({ code: 'UNAUTHENTICATED' }), internal: false };
    case 403:
      return { error: new ApiError({ code: 'PERMISSION_DENIED' }), internal: false };
    case 404:
    case 405:
      return { error: new ApiError({ code: 'NOT_FOUND' }), internal: false };
    case 413:
      return { error: new ApiError({ code: 'PAYLOAD_TOO_LARGE' }), internal: false };
    case 415:
      return { error: new ApiError({ code: 'UNSUPPORTED_MEDIA_TYPE' }), internal: false };
    case 429:
      return { error: new ApiError({ code: 'RATE_LIMITED' }), internal: false };
    case 503:
      return { error: new ApiError({ code: 'SERVICE_UNAVAILABLE' }), internal: false };
    case undefined:
    default:
      return {
        error: new ApiError({ code: 'INTERNAL' }, { cause: exception }),
        internal: true,
      };
  }
}

/** Sends the envelope for a failure. Used by the gateway and the global filter. */
export async function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  exception: unknown,
  documentationBaseUrl: string,
  localizer?: ErrorLocalizer,
): Promise<void> {
  const { error, internal } = classify(exception);
  if (internal) request.log.error({ err: exception }, 'unhandled error');
  let body = toErrorBody(error, request.id, documentationBaseUrl);
  if (localizer !== undefined) {
    try {
      const header: string | string[] | undefined = request.headers['accept-language'];
      body = await localizer.localize(body, typeof header === 'string' ? header : header?.[0]);
    } catch (failure) {
      // A catalog problem must never hide the real error: the English envelope goes out.
      request.log.error({ err: failure }, 'could not localize the error envelope');
    }
  }
  await reply.status(error.status).headers(error.headers).send(body);
}

/** Renders failures of routes the gateway does not own (framework 404s, parse errors, probes). */
@Catch()
export class ApiExceptionFilter implements ExceptionFilter {
  constructor(
    private readonly documentationBaseUrl: string,
    private readonly localizer?: ErrorLocalizer,
  ) {}

  async catch(exception: unknown, host: ArgumentsHost): Promise<void> {
    const http = host.switchToHttp();
    await sendError(
      http.getRequest<FastifyRequest>(),
      http.getResponse<FastifyReply>(),
      exception,
      this.documentationBaseUrl,
      this.localizer,
    );
  }
}
