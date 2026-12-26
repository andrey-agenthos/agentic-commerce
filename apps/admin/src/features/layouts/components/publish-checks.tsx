import type { LayoutAllowedActions } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button } from '../../../shared/ui';
import { publishChecksQuery, type Client } from '../api/queries';
import { fieldsOf, placeOf, type LayoutDocument, type Place } from '../lib/draft';
import { fieldLabel, humanize, labelText } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';
import { issueText } from '../lib/problems';

/** "To finish before publishing" (F27 §12.3): what the saved draft lacks, each line opens its section. */
export function PublishChecks({
  layoutId,
  doc,
  allowed,
  client,
  language,
  dirty,
  onSelect,
}: {
  layoutId: string;
  doc: LayoutDocument;
  allowed: LayoutAllowedActions;
  client: Client;
  language: string;
  dirty: boolean;
  onSelect: (sectionId: string) => void;
}) {
  const t = useT();
  const { data: checks } = useQuery(publishChecksQuery(client, layoutId));
  if (!checks) return null;

  /** "Hero, Main, Title": the section, the place in it and the field. */
  const describe = (place: Place | null): string => {
    if (!place) return '';
    const zone = allowed.zones.find((entry) => entry.key === place.zone);
    if (!place.section) return labelText(zone?.label, language, place.zone);
    const { section, node, slot, field } = place;
    const actions = allowed.sections.find((entry) => entry.node_id === section.id);
    const own = node === null || node.id === section.id;
    const specs = fieldsOf(own ? actions?.fields : allowed.block_types[node.type]?.fields);
    const key = field?.split(/[.[]/)[0];
    const spec = key === undefined ? undefined : specs[key];
    return [
      labelText(actions?.label, language, section.type),
      ...(slot === null ? [] : [humanize(slot)]),
      ...(key === undefined ? [] : [spec ? fieldLabel(spec, language, key) : humanize(key)]),
      ...(field?.endsWith('.alt_override') === true ? [t(m.fields.alt)] : []),
    ].join(', ');
  };

  return (
    <Card title={t(m.checks.title)}>
      {checks.errors.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.checks.none)}</p>
      ) : (
        <ul className="flex flex-col">
          {checks.errors.map((issue) => {
            const place = placeOf(doc, issue.field);
            const where = describe(place);
            const problem = issueText(t, issue);
            const text = where === '' ? problem : t(m.checks.line, { place: where, problem });
            const section = place?.section;
            return (
              <li key={`${issue.field}:${issue.code}`} className="text-sm">
                {section ? (
                  <Button
                    variant="ghost"
                    className="h-auto min-h-8 w-full justify-start px-2 py-1 text-left font-normal whitespace-normal!"
                    onClick={() => {
                      onSelect(section.id);
                    }}
                  >
                    {text}
                  </Button>
                ) : (
                  <span className="px-2">{text}</span>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {dirty ? <p className="text-muted-fg text-xs">{t(m.checks.unsaved)}</p> : null}
    </Card>
  );
}
