/** Placeholder types of `ui_message.placeholders` (F26 §5.3, BR-F26-08). */
export const PLACEHOLDER_TYPES = [
  'string',
  'number',
  'integer',
  'money',
  'date',
  'time',
  'datetime',
  'relative_time',
  'unit',
  'list',
  'enum_ref',
  'plural',
  'select',
  'tag',
] as const;
export type PlaceholderType = (typeof PLACEHOLDER_TYPES)[number];

export const ALLOWED_TAGS = ['b', 'i', 'code', 'link', 'br', 'kbd'] as const;
export type AllowedTag = (typeof ALLOWED_TAGS)[number];

export const UI_ELEMENTS = [
  'button',
  'label',
  'title',
  'heading',
  'tooltip',
  'placeholder',
  'message',
  'toast',
  'email_subject',
  'email_body',
  'enum_label',
  'aria',
  'other',
] as const;
export type UiElement = (typeof UI_ELEMENTS)[number];

export const OVERRIDE_SCOPES = ['none', 'org', 'environment'] as const;
export type OverrideScope = (typeof OVERRIDE_SCOPES)[number];

export interface PlaceholderSpec {
  readonly name: string;
  readonly type: PlaceholderType;
  /** A realistic value, shown to translators and used to measure `max_length`. */
  readonly example: string | number;
}

/** What a module writes next to the code that shows the text. */
export interface MessageDefinition<K extends string = string> {
  /** `<namespace>.<area>.<name>`, BR-F26-01. Never computed. */
  readonly key: K;
  /** English ICU MessageFormat text. */
  readonly source: string;
  /** Translator context (BR-F26-07): where it appears, what the placeholders mean, tone. */
  readonly description: string;
  readonly ui_element: UiElement;
  readonly placeholders?: readonly PlaceholderSpec[];
  readonly allowed_tags?: readonly AllowedTag[];
  /** Required for buttons, labels and email subjects (BR-F26-07). */
  readonly max_length?: number;
  /** Who may rename the text: `org` terminology overrides, `environment` for namespace `storefront`. */
  readonly override?: 'org' | 'environment';
}

/** What `defineMessage` returns and what the F26.3/F26.4 runtimes accept. */
export interface MessageDescriptor<K extends string = string> {
  readonly key: K;
  readonly source: string;
}
