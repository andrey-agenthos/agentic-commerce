export const CAMPAIGN_TABS = ['automations', 'one_time', 'audiences'] as const;
export type CampaignTab = (typeof CAMPAIGN_TABS)[number];
