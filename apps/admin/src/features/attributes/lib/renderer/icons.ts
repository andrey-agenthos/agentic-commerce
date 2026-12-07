import {
  AtSign,
  Calendar,
  CalendarClock,
  Globe,
  Hash,
  Link,
  Link2,
  ListChecks,
  ListCollapse,
  Palette,
  Paperclip,
  Pilcrow,
  ToggleLeft,
  Type,
  type LucideIcon,
} from 'lucide-react';
import type { InputType } from './value';

/** Input type icons (F06 §12.4.5). */
export const INPUT_TYPE_ICONS: Readonly<Record<InputType, LucideIcon>> = {
  dropdown: ListCollapse,
  multiselect: ListChecks,
  swatch: Palette,
  boolean: ToggleLeft,
  plain_text: Type,
  rich_text: Pilcrow,
  numeric: Hash,
  date: Calendar,
  date_time: CalendarClock,
  file: Paperclip,
  reference: Link,
  multi_reference: Link2,
  url: Globe,
  email: AtSign,
};
