// The public surface of the messaging settings feature (F19 §12.14, FE-02).
export { MessagingSettingsPage } from './pages/messaging-settings-page';
export {
  automationSettingsQuery,
  frequencyCapsQuery,
  channelConfigsQuery,
  senderIdentitiesQuery,
  subscriptionTopicsQuery,
} from './api/queries';
export { messagingMessages } from './lib/messages';
