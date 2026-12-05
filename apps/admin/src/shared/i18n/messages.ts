// English-only stand-in for packages/messages (F26.1). The shape follows F26 §8 `defineMessage`, so
// swapping the import is the whole migration: every string stays behind a declaration (FE-49).

export type MessageParams = Readonly<Record<string, string | number>>;

export type MessageDescriptor = {
  /** Stable key, `<namespace>.<name>` (F26 BR-F26-01). */
  readonly key: string;
  /** The English source text; `{name}` marks a placeholder. */
  readonly source: string;
  /** Context for translators. */
  readonly description?: string;
};

export function defineMessage(descriptor: MessageDescriptor): MessageDescriptor {
  return descriptor;
}

export type Translate = (message: MessageDescriptor, params?: MessageParams) => string;

/** Fills `{name}` placeholders; an unknown placeholder stays visible so a missing param is noticed. */
export function formatMessage(message: MessageDescriptor, params: MessageParams = {}): string {
  return message.source.replace(/\{([a-z_]+)\}/g, (match, name: string) =>
    Object.hasOwn(params, name) ? String(params[name]) : match,
  );
}
