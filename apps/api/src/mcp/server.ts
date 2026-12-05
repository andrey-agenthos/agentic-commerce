/* eslint-disable @typescript-eslint/no-deprecated -- the low-level Server is the right one here:
   each session has its own tool list, computed from the operation registry and the session's
   permissions, which McpServer's register-a-tool API cannot express (04 §1: tools are generated). */
import { Server } from '@modelcontextprotocol/sdk/server/index.js';

export type SdkServer = Server;

export function createSdkServer(
  info: { name: string; version: string },
  options: { instructions: string },
): SdkServer {
  return new Server(info, {
    capabilities: { tools: { listChanged: true }, logging: {} },
    instructions: options.instructions,
  });
}
/* eslint-enable @typescript-eslint/no-deprecated -- end of the one place the low-level Server is used */
