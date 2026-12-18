// §8.6 success URL: the F05 §5.2.1 template syntax with `{order_token}`, `{order_number}`,
// `{checkout_id}` and `{locale}`, each value URL-encoded. The origin was checked when the
// template was saved (hosted_checkout_channel_settings.update).

export function renderSuccessUrl(
  template: string,
  values: Readonly<Record<string, string>>,
): string {
  return template
    .replace(/\{([a-z_]+)\}/g, (whole, name: string) =>
      name in values ? encodeURIComponent(values[name] ?? '') : whole,
    )
    .replace(/\{\{/g, '{')
    .replace(/\}\}/g, '}');
}
