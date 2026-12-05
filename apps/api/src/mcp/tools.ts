import {
  mcpToolName,
  toJsonSchema,
  type JsonSchema,
  type Operation,
  type OperationRegistry,
} from '@commerce/contracts';
import type { Tool } from '@modelcontextprotocol/sdk/types.js';
import { TEXTS } from './texts.js';
import { toolsetsOf } from './toolsets.js';

export type ToolKind = 'read' | 'write' | 'destructive';

/** A tool generated from an operation (F04 §8.18). */
export type GeneratedTool = {
  name: string;
  operation: Operation;
  kind: ToolKind;
  readOnly: boolean;
  /** Built-in toolsets the tool belongs to. */
  toolsets: readonly string[];
  /** What `tools/list` returns for it. */
  definition: Tool;
};

const READ_KINDS = new Set(['get', 'list', 'read_action']);

/** Is the operation callable through MCP at all? Admin operations only, unless excluded (8.18). */
export function isMcpOperation(operation: Operation): boolean {
  return operation.surface === 'admin' && !operation.mcp.exclude;
}

export function isReadOperation(operation: Operation): boolean {
  return READ_KINDS.has(operation.kind);
}

/** Does the operation need the confirmation protocol (BR-F04-93, F04.17)? Dry-run alone does not satisfy it. */
export function needsConfirmation(operation: Operation): boolean {
  return operation.destructive || operation.moneyMoving || operation.bulk;
}

function describe(operation: Operation): string {
  const parts = [operation.summary];
  if (operation.mcp.notes !== '') parts.push(operation.mcp.notes);
  if (operation.permissions.length > 0) {
    parts.push(TEXTS.requiredPermissions + operation.permissions.join(', '));
  }
  if (operation.kind === 'list') parts.push(TEXTS.paginated);
  return `${parts[0]}\n\n${parts.slice(1).join('\n')}`.trim();
}

function isObjectSchema(schema: JsonSchema): boolean {
  return schema['type'] === 'object';
}

/** The tool an operation becomes. No hand-written tool exists: this is the one place they are made. */
export function toolFor(operation: Operation): GeneratedTool {
  const name = mcpToolName(operation.name);
  const readOnly = isReadOperation(operation);
  const inputSchema = toJsonSchema(operation.input, 'input');
  const outputSchema = toJsonSchema(operation.output, 'output');
  const toolsets = toolsetsOf(name, operation.toolsets);
  const definition: Tool = {
    name,
    title: operation.title,
    description: describe(operation),
    inputSchema: { ...inputSchema, type: 'object' },
    ...(isObjectSchema(outputSchema) ? { outputSchema: outputSchema as Tool['outputSchema'] } : {}),
    annotations: {
      readOnlyHint: readOnly,
      destructiveHint: !readOnly && operation.destructive,
      idempotentHint: operation.idempotent,
      openWorldHint: operation.externalEffects,
    },
    _meta: {
      operation: operation.name,
      permissions: [...operation.permissions],
      toolsets,
    },
  };
  return {
    name,
    operation,
    kind: readOnly
      ? 'read'
      : operation.destructive || operation.moneyMoving
        ? 'destructive'
        : 'write',
    readOnly,
    toolsets,
    definition,
  };
}

/** Tools for every MCP-callable operation of the registry, sorted by name. */
export function generateTools(registry: OperationRegistry): GeneratedTool[] {
  return registry
    .list('admin')
    .filter(isMcpOperation)
    .map(toolFor)
    .sort((a, b) => a.name.localeCompare(b.name));
}
