import { defineMessage } from '@commerce/messages';

// F14 §8.16 the README of an export file, in the person's language.

export const EXPORT_README = [
  defineMessage({
    key: 'storefront.data_export.intro',
    source: 'This file holds the personal data we store about you.',
    description:
      'First line of the README file inside the ZIP a customer downloads with their data.',
    ui_element: 'message',
  }),
  defineMessage({
    key: 'storefront.data_export.folders',
    source:
      'Every folder is one kind of data, for example your orders or your addresses. The .csv files open in a spreadsheet; the .json files hold the same data for other programs.',
    description: 'README of a data export: how the folders and the two file formats are organized.',
    ui_element: 'message',
  }),
  defineMessage({
    key: 'storefront.data_export.manifest',
    source: 'manifest.json lists every section with its number of records.',
    description: 'README of a data export: what manifest.json is. Keep the file name.',
    ui_element: 'message',
  }),
  defineMessage({
    key: 'storefront.data_export.private',
    source: 'Keep this file private: anyone who has it can read your data.',
    description: 'README of a data export: warning to keep the file safe.',
    ui_element: 'message',
  }),
] as const;
