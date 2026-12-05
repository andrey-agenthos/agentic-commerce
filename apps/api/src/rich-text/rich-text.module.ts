import { richTextRenderHtml, richTextValidate } from '@commerce/contracts';
import { renderHtml } from '@commerce/rich-text';
import { Inject, Module, type DynamicModule, type OnModuleInit } from '@nestjs/common';
import { OperationHandlers } from '../gateway/handlers.js';
import { normalizeRichText } from './rich-text.js';

/** Binds `rich_text.validate` and `rich_text.render_html` (F21.1). */
@Module({})
export class RichTextModule implements OnModuleInit {
  constructor(@Inject(OperationHandlers) private readonly handlers: OperationHandlers) {}

  static forRoot(): DynamicModule {
    return { module: RichTextModule };
  }

  onModuleInit(): void {
    this.handlers.implement(richTextValidate, async (input, context) => {
      const result = await normalizeRichText({
        document: input.document,
        policy: input.field_policy,
        prefix: 'document',
        canWriteHtml: context.principal.permissions.has('pages:write_html'),
      });
      return result;
    });
    this.handlers.implement(richTextRenderHtml, async (input, context) => {
      const result = await normalizeRichText({
        document: input.document,
        policy: input.field_policy,
        prefix: 'document',
        canWriteHtml: context.principal.permissions.has('pages:write_html'),
      });
      return { html: renderHtml(result.document) };
    });
  }
}
