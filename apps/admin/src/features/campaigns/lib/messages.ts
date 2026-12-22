import { defineMessage } from '@commerce/messages';

/** F19 §12.0.3 the *Campaigns* area: its tabs and the switch of §12.0.2. */
export const campaignsMessages = {
  title: defineMessage({
    key: 'campaigns.area.title',
    source: 'Campaigns',
    description: 'Title of the Campaigns area of the dashboard.',
    ui_element: 'title',
  }),
  tabs: {
    automations: defineMessage({
      key: 'campaigns.area.tab_automations',
      source: 'Automations',
      description: 'Tab of the Campaigns area: emails that send themselves.',
      ui_element: 'label',
      max_length: 24,
    }),
    one_time: defineMessage({
      key: 'campaigns.area.tab_one_time',
      source: 'One-time emails',
      description: 'Tab of the Campaigns area: emails sent once to an audience.',
      ui_element: 'label',
      max_length: 24,
    }),
    audiences: defineMessage({
      key: 'campaigns.area.tab_audiences',
      source: 'Audiences',
      description: 'Tab of the Campaigns area: saved groups of customers chosen by rules.',
      ui_element: 'label',
      max_length: 24,
    }),
  },
  technicalDetails: defineMessage({
    key: 'campaigns.area.technical_details',
    source: 'Show technical details',
    description: 'Switch that also shows ids and code. Off by default.',
    ui_element: 'label',
    max_length: 40,
  }),
  automationsSoon: defineMessage({
    key: 'campaigns.area.automations_soon',
    source: 'Automations will appear here.',
    description: 'Empty state of the Automations tab until automations can be set up.',
    ui_element: 'message',
  }),
  oneTimeSoon: defineMessage({
    key: 'campaigns.area.one_time_soon',
    source: 'One-time emails will appear here.',
    description: 'Empty state of the One-time emails tab until they can be sent.',
    ui_element: 'message',
  }),
};
