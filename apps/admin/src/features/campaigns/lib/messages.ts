import { defineMessage } from '@commerce/messages';

/** F19 §12.0.3 the *Campaigns* area: its tabs and the switch of §12.0.2. */
export const campaignsMessages = {
  title: defineMessage({
    key: 'campaigns.area.title',
    source: 'Campaigns',
    description: 'Title of the Campaigns area of the dashboard.',
    ui_element: 'title',
  }),
  technicalDetails: defineMessage({
    key: 'campaigns.area.technical_details',
    source: 'Show technical details',
    description: 'Switch that also shows ids and code. Off by default.',
    ui_element: 'label',
    max_length: 40,
  }),
};
