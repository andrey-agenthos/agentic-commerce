import { z } from 'zod';
import { ErrorBodySchema } from './errors.js';
import { mcpToolName, type Operation, type OperationRegistry, type Surface } from './registry.js';

export type JsonSchema = Record<string, unknown>;

/**
 * JSON Schema 2020-12 of a Zod schema, the one conversion OpenAPI and MCP tools share.
 * `io: 'input'` is what a caller sends (defaults optional), `'output'` what comes back.
 */
export function toJsonSchema(schema: z.ZodType, io: 'input' | 'output'): JsonSchema {
  const json = z.toJSONSchema(schema, {
    target: 'draft-2020-12',
    io,
    unrepresentable: 'any',
  }) as JsonSchema;
  delete json['$schema'];
  return json;
}

export function pathParameterNames(path: string): string[] {
  return [...path.matchAll(/\{([a-z][a-z0-9_]*)\}/g)].map((match) => match[1] as string);
}

/** An operation's input without its path parameters: what travels in the query or the body. */
export function inputWithoutPath(operation: Operation): z.ZodType {
  const omit: Record<string, true> = {};
  for (const name of pathParameterNames(operation.http.path)) omit[name] = true;
  return operation.input.omit(omit);
}

/** The base path of a surface on its host (9.1). Admin is also served on the org host at /env/api. */
export const SURFACE_BASE_PATH: Readonly<Record<Surface, string>> = {
  admin: '/admin/api',
  storefront: '/storefront/api',
  org: '/org/api',
};

/** Admin operations on `api.{platform}`, which picks the environment with `X-Environment`. */
export const ORG_HOST_ENV_BASE_PATH = '/env/api';

type OpenApiOptions = { surface: Surface; title: string; version: string; basePath?: string };

/**
 * An OpenAPI 3.1 document for one surface, generated from the registry (04 §4.2). Authentication
 * schemes are added by F04.2; until then every operation lists only its permissions.
 */
export function buildOpenApiDocument(
  registry: OperationRegistry,
  options: OpenApiOptions,
): JsonSchema {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const operation of registry.list(options.surface)) {
    const path = operation.http.path.replace(/\{([a-z0-9_]+)\}/g, '{$1}');
    const entry = (paths[path] ??= {});
    entry[operation.http.method.toLowerCase()] = describeOperation(operation);
  }
  return {
    openapi: '3.1.0',
    info: { title: options.title, version: options.version },
    servers: [{ url: options.basePath ?? SURFACE_BASE_PATH[options.surface] }],
    paths,
    components: { schemas: { ErrorBody: toJsonSchema(ErrorBodySchema, 'output') } },
  };
}

function describeOperation(operation: Operation): JsonSchema {
  const pathNames = pathParameterNames(operation.http.path);
  const bodySchema = toJsonSchema(inputWithoutPath(operation), 'input');
  const parameters: JsonSchema[] = pathNames.map((name) => ({
    name,
    in: 'path',
    required: true,
    schema: toJsonSchema(operation.input.shape[name] as z.ZodType, 'input'),
  }));
  const hasBody = operation.http.method !== 'GET';
  if (!hasBody) {
    const properties = (bodySchema['properties'] ?? {}) as Record<string, JsonSchema>;
    const required = new Set((bodySchema['required'] ?? []) as string[]);
    for (const [name, schema] of Object.entries(properties)) {
      parameters.push({ name, in: 'query', required: required.has(name), schema });
    }
  }
  return {
    operationId: operation.name,
    summary: operation.title,
    description: operation.summary,
    tags: [operation.name.split('.')[0]],
    parameters,
    ...(hasBody
      ? { requestBody: { required: true, content: { 'application/json': { schema: bodySchema } } } }
      : {}),
    responses: {
      [String(operation.http.success)]: {
        description: 'Success',
        content: { 'application/json': { schema: toJsonSchema(operation.output, 'output') } },
      },
      default: {
        description: 'Error',
        content: {
          'application/json': { schema: { $ref: '#/components/schemas/ErrorBody' } },
        },
      },
    },
    'x-permissions': operation.permissions,
    'x-mcp-tool': operation.mcp.exclude ? null : mcpToolName(operation.name),
  };
}
