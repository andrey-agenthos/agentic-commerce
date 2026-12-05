import { Module, type DynamicModule } from '@nestjs/common';
import { MCP_CONFIG, MCP_QUOTA, MCP_RECORDER, MCP_SETTINGS, McpEndpoint } from './endpoint.js';
import { McpQuota, PostgresMcpUsage, type McpUsageReader } from './quota.js';
import {
  DEFAULT_MCP_CONFIG,
  DefaultMcpSettings,
  type McpConfig,
  type McpSettingsReader,
} from './ports.js';
import { PostgresMcpRecorder, type McpRecorder } from './recorder.js';

export type McpOptions = {
  config?: Partial<McpConfig>;
  /** Defaults to the Postgres log. */
  recorder?: McpRecorder;
  /** Defaults to the §5.17 defaults for every environment until developer settings exist. */
  settings?: McpSettingsReader;
  /** Where the month's calls are counted for the hard cap; defaults to the tool-call log. */
  usage?: McpUsageReader;
};

/** The MCP server of F04.16. The gateway module is global, so its tokens are available here. */
@Module({})
export class McpModule {
  static forRoot(options: McpOptions = {}): DynamicModule {
    return {
      module: McpModule,
      providers: [
        { provide: MCP_CONFIG, useValue: { ...DEFAULT_MCP_CONFIG, ...options.config } },
        { provide: MCP_RECORDER, useValue: options.recorder ?? new PostgresMcpRecorder() },
        { provide: MCP_SETTINGS, useValue: options.settings ?? new DefaultMcpSettings() },
        { provide: MCP_QUOTA, useValue: new McpQuota(options.usage ?? new PostgresMcpUsage()) },
        McpEndpoint,
      ],
      exports: [McpEndpoint],
    };
  }
}
