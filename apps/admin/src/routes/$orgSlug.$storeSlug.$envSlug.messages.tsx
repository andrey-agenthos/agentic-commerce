import { createFileRoute } from '@tanstack/react-router';
import { requirePermission } from '../app/require-permission';
import {
  MessageLogPage,
  messageLogMessages,
  messageLogSearchSchema,
} from '../features/message-log';

export const Route = createFileRoute('/$orgSlug/$storeSlug/$envSlug/messages')({
  validateSearch: messageLogSearchSchema,
  staticData: { title: messageLogMessages.title },
  beforeLoad: ({ context }) =>
    requirePermission(context, 'messages:read', messageLogMessages.title),
  component: MessageLogPage,
});
