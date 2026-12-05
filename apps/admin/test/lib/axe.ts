import axe from 'axe-core';

/** Violations of the WCAG 2 A/AA rules axe can check in jsdom (no colour contrast: jsdom has no layout). */
export async function violations(container: Element): Promise<string[]> {
  const result = await axe.run(container, {
    runOnly: ['wcag2a', 'wcag2aa'],
    rules: { 'color-contrast': { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map(
    (item) => `${item.id}: ${item.nodes.map((n) => n.html).join(' | ')}`,
  );
}
