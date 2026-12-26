import type { LayoutAllowedActions } from '@commerce/contracts';
import { ChevronDown, ChevronUp, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import {
  Button,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
  StatusBadge,
  cn,
} from '../../../shared/ui';
import type { LayoutEditor } from '../hooks/use-layout-editor';
import { fieldsOf, headlineOf, nodesOf, type SectionNode } from '../lib/draft';
import { labelText } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';

type Props = {
  allowed: LayoutAllowedActions;
  editor: LayoutEditor;
  language: string;
  selected: string | undefined;
  onSelect: (sectionId: string | undefined) => void;
};

/** The zones of the template with their sections (F27 §12.3). */
export function ZoneList(props: Props) {
  return props.allowed.zones.map((zone) => <ZoneCard key={zone.key} zone={zone} {...props} />);
}

function ZoneCard({
  zone,
  allowed,
  editor,
  language,
  selected,
  onSelect,
}: Props & { zone: LayoutAllowedActions['zones'][number] }) {
  const t = useT();
  const [removing, setRemoving] = useState<{ id: string; name: string } | null>(null);
  const [dragged, setDragged] = useState<string | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const sections = editor.doc.zones[zone.key] ?? [];
  const title = labelText(zone.label, language, zone.key);
  const structure = allowed.can.structure && zone.mode === 'open';
  const draggable = structure && !editor.busy;

  if (zone.mode === 'fixed') {
    return (
      <Card title={title}>
        <p className="text-muted-fg text-sm">{t(m.zones.fixed)}</p>
      </Card>
    );
  }

  const add = async (type: string) => {
    const result = await editor.addSection(zone.key, type);
    if (result?.node_id) onSelect(result.node_id);
  };
  const endDrag = () => {
    setDragged(null);
    setOver(null);
  };

  return (
    <Card
      title={title}
      actions={
        <span className="num text-muted-fg text-xs">
          {t(m.zones.count, { count: sections.length, max: zone.max })}
        </span>
      }
    >
      {zone.mode === 'content_only' ? (
        <p className="text-muted-fg text-xs">{t(m.zones.contentOnly)}</p>
      ) : null}
      {sections.length === 0 ? (
        <p className="text-muted-fg text-sm">{t(m.zones.empty)}</p>
      ) : (
        <ol className="flex flex-col gap-1" aria-label={title}>
          {sections.map((section, index) => {
            const definition = allowed.sections.find((entry) => entry.node_id === section.id);
            const name = labelText(definition?.label, language, section.type);
            const headline = [section, ...Object.values(section.slots)]
              .map((node) =>
                headlineOf(
                  node,
                  fieldsOf(
                    node === section ? definition?.fields : allowed.block_types[node.type]?.fields,
                  ),
                  editor.edits,
                ),
              )
              .find((text) => text !== undefined);
            return (
              <li
                key={section.id}
                draggable={draggable}
                onDragStart={(event) => {
                  event.dataTransfer.effectAllowed = 'move';
                  event.dataTransfer.setData('text/plain', section.id);
                  setDragged(section.id);
                }}
                onDragEnd={endDrag}
                onDragOver={(event) => {
                  if (dragged === null) return;
                  event.preventDefault();
                  setOver(index);
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  if (dragged !== null && dragged !== section.id) {
                    void editor.moveSection(dragged, zone.key, index);
                  }
                  endDrag();
                }}
                className={cn(
                  'border-border flex items-center gap-1 rounded-md border pr-1',
                  section.id === selected && 'border-accent glow-selected',
                  dragged === section.id && 'opacity-50',
                  over === index && dragged !== section.id && 'bg-subtle',
                )}
              >
                {structure ? (
                  <GripVertical
                    aria-hidden="true"
                    className="text-muted-fg ml-1 size-4 shrink-0 cursor-grab max-lg:hidden"
                  />
                ) : null}
                <Button
                  variant="ghost"
                  aria-current={section.id === selected ? 'true' : undefined}
                  className="h-auto min-h-10 min-w-0 flex-1 justify-start px-2 py-1.5"
                  onClick={() => {
                    onSelect(section.id);
                  }}
                >
                  <span className="flex min-w-0 flex-col items-start">
                    <span className="max-w-full truncate">{name}</span>
                    {headline === undefined ? null : (
                      <span className="text-muted-fg max-w-full truncate text-xs font-normal">
                        {headline}
                      </span>
                    )}
                  </span>
                  <SectionState section={section} editor={editor} />
                </Button>
                {structure ? (
                  <>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === 0 || editor.busy}
                      aria-label={t(m.zones.moveUp, { name })}
                      onClick={() => void editor.moveSection(section.id, zone.key, index - 1)}
                    >
                      <ChevronUp className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={index === sections.length - 1 || editor.busy}
                      aria-label={t(m.zones.moveDown, { name })}
                      onClick={() => void editor.moveSection(section.id, zone.key, index + 1)}
                    >
                      <ChevronDown className="size-4" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      disabled={editor.busy}
                      aria-label={t(m.zones.remove, { name })}
                      onClick={() => {
                        setRemoving({ id: section.id, name });
                      }}
                    >
                      <Trash2 className="size-4" />
                    </Button>
                  </>
                ) : null}
              </li>
            );
          })}
        </ol>
      )}
      {!structure ? null : zone.can_add.length === 0 ? (
        <p className="text-muted-fg text-xs">{t(m.zones.full)}</p>
      ) : (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              className="self-start"
              disabled={editor.busy}
              aria-label={t(m.zones.addTo, { zone: title })}
            >
              <Plus aria-hidden="true" className="size-4" />
              {t(m.zones.add)}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="max-h-80 overflow-y-auto">
            {zone.can_add.map((entry) => (
              <DropdownMenuItem key={entry.type} onSelect={() => void add(entry.type)}>
                {labelText(entry.label, language, entry.type)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      <ConfirmDialog
        open={removing !== null}
        onOpenChange={(open) => {
          if (!open) setRemoving(null);
        }}
        title={t(m.zones.removeTitle, { name: removing?.name ?? '' })}
        body={t(m.zones.removeBody)}
        confirmLabel={t(m.zones.removeConfirm)}
        destructive
        onConfirm={() => {
          if (!removing) return;
          if (removing.id === selected) onSelect(undefined);
          void editor.removeNode(removing.id);
        }}
      />
    </Card>
  );
}

/** What the row says about a section: its problems, else its unsaved values. */
function SectionState({ section, editor }: { section: SectionNode; editor: LayoutEditor }) {
  const t = useT();
  const nodes = nodesOf(section);
  const problems = nodes.flatMap((node) => Object.keys(editor.problems.byNode[node.id] ?? {}));
  if (problems.length > 0) {
    return <StatusBadge tone="bad">{t(m.zones.errors, { count: problems.length })}</StatusBadge>;
  }
  return nodes.some((node) => editor.edits[node.id]) ? (
    <StatusBadge tone="info">{t(m.zones.unsaved)}</StatusBadge>
  ) : null;
}
