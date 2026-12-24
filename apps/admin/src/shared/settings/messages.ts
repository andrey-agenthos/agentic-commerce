import { defineMessage } from '../i18n';

const m = (key: string, source: string) => defineMessage({ key: `ui.settings.${key}`, source });

export const settingsLayoutMessages = {
  readOnly: m('read_only', 'You can view these settings but not change them.'),
  saved: m('saved', 'Settings saved.'),
  range: m('range', 'From {min} to {max}.'),
  outOfRange: m('out_of_range', 'Enter a whole number from {min} to {max}.'),
  days: m('unit.days', 'days'),
  seconds: m('unit.seconds', 'seconds'),
  minutes: m('unit.minutes', 'minutes'),
  hours: m('unit.hours', 'hours'),
  megabytes: m('unit.megabytes', 'MB'),
  pixels: m('unit.pixels', 'px'),
  percent: m('unit.percent', '%'),
} as const;
