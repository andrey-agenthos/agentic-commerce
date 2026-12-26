import { ApiError, toErrorBody, type ErrorBody, type StandardErrorCode } from '@commerce/contracts';
import { databaseErrorOf } from '@commerce/db';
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
 * What a client is told when the database refused a statement and no handler gave a better answer.
 * A constraint or a value error reaching this point is a missing check in the operation, so those are
 * still logged as errors; the client gets a 4xx it can act on instead of a 500.
 */
const DATABASE_ERRORS: Record<string, { code: StandardErrorCode; internal: boolean }> = {
  '22001': { code: 'TOO_LONG', internal: true },
  '22003': { code: 'OUT_OF_RANGE', internal: true },
  '23502': { code: 'REQUIRED', internal: true },
  '23503': { code: 'INVALID_REFERENCE', internal: true },
  '23505': { code: 'UNIQUE', internal: true },
  '23514': { code: 'INVALID', internal: true },
  '40001': { code: 'CONFLICT', internal: false },
  '40P01': { code: 'CONFLICT', internal: false },
  '55P03': { code: 'CONFLICT', internal: false },
  '57014': { code: 'TIMEOUT', internal: true },
  '53300': { code: 'SERVICE_UNAVAILABLE', internal: true },
  '57P01': { code: 'SERVICE_UNAVAILABLE', internal: true },
  '57P02': { code: 'SERVICE_UNAVAILABLE', internal: true },
  '57P03': { code: 'SERVICE_UNAVAILABLE', internal: true },
  '08006': { code: 'SERVICE_UNAVAILABLE', internal: true },
  ECONNREFUSED: { code: 'SERVICE_UNAVAILABLE', internal: true },
  ECONNRESET: { code: 'SERVICE_UNAVAILABLE', internal: true },
  ETIMEDOUT: { code: 'SERVICE_UNAVAILABLE', internal: true },
  ENOTFOUND: { code: 'SERVICE_UNAVAILABLE', internal: true },
};

/** Statement text and values never reach the client: only the code, the field and what refers. */
function fromDatabase(exception: unknown): Classified | undefined {
  const found = databaseErrorOf(exception);
  const mapped = found && DATABASE_ERRORS[found.code];
  if (!mapped) return undefined;
  // The same SQLSTATE says that a row still has references, which is an ordinary answer.
  if (found.code === '23503' && STILL_REFERENCED.test(messagesOf(exception))) {
    const references = found.table === null ? [] : [{ type: found.table }];
    return {
      error: new ApiError({ code: 'DEPENDENCY', details: { references } }, { cause: exception }),
      internal: false,
    };
  }
  const field = found.code.startsWith('23')
    ? found.columns.findLast((column) => !TENANT_COLUMNS.has(column))
    : undefined;
  return {
    error: new ApiError(
      { code: mapped.code, ...(field === undefined ? {} : { field }) },
      { cause: exception },
    ),
    internal: mapped.internal,
  };
}

const STILL_REFERENCED = /update or delete on table/;
const TENANT_COLUMNS = new Set(['environment_id', 'organization_id', 'id']);

function messagesOf(exception: unknown): string {
  return exception instanceof Error ? `${exception.message}\n${messagesOf(exception.cause)}` : '';
}

/**
 * Maps anything thrown while serving a request to the error envelope (9.3.1): ApiErrors as they
 * are, framework and Fastify errors by status (body too large, media type, malformed JSON, no
 * route), refusals of the database by their SQLSTATE, everything else to INTERNAL without its message. Only `internal` ones are logged as errors.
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
    default: {
      const database = fromDatabase(exception);
      if (database) return database;
      return {
        error: new ApiError({ code: 'INTERNAL' }, { cause: exception }),
        internal: true,
      };
    }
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
