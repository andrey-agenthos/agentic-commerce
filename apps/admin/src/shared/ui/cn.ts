/** Joins class names, skipping falsy values (the shadcn `cn` without a merge step: variants never overlap). */
export function cn(...parts: readonly (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}
