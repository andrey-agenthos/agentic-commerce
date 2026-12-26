import type { LayoutAllowedActions } from '@commerce/contracts';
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
  Select,
} from '../../../shared/ui';
import type { LayoutEditor } from '../hooks/use-layout-editor';
import {
  currentValues,
  fieldsOf,
  type BlockNode,
  type SectionActions,
  type SectionNode,
} from '../lib/draft';
import { humanize, labelText, textOf } from '../lib/labels';
import { layoutsMessages as m } from '../lib/messages';
import { ArrangementPicker } from './arrangement-picker';
import type { FieldEnv } from './field-support';
import { FieldList } from './value-field';

type Props = {
  section: SectionNode;
  /** What the user may do with the section. */
  actions: SectionActions;
  allowed: LayoutAllowedActions;
  editor: LayoutEditor;
  env: FieldEnv;
};

/** The form of one section (F27 §12.3): arrangement, look, fields, places and unplaced blocks. */
export function SectionForm({ section, actions, allowed, editor, env }: Props) {
  const t = useT();
  const { language } = env;
  const structure = allowed.can.structure && !editor.busy;
  const specs = fieldsOf(actions.fields);
  const help = textOf(actions.help, language);
  const arrangement = actions.layout_options.length > 1;
  const look = allowed.can.structure && actions.variants.length > 0;
  return (
    <div className="flex flex-col gap-4">
      <Card
        title={labelText(actions.label, language, section.type)}
        {...(help === undefined ? {} : { description: help })}
      >
        {actions.deprecated ? (
          <p className="text-warn-fg text-sm">{t(m.section.deprecated)}</p>
        ) : null}
        {arrangement ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-sm font-medium">{t(m.section.layout)}</span>
            <ArrangementPicker
              options={actions.layout_options}
              value={section.layout}
              language={language}
              disabled={!structure}
              onChange={(option) => {
                void editor.setArrangement(section.id, option, section.variant ?? null);
              }}
            />
          </div>
        ) : null}
        {look ? (
          <div className="flex max-w-60 flex-col gap-1">
            <label htmlFor="section-variant" className="text-sm font-medium">
              {t(m.section.variant)}
            </label>
            <Select
              id="section-variant"
              value={section.variant ?? ''}
              disabled={!structure}
              onValueChange={(next) => {
                void editor.setArrangement(section.id, section.layout, next === '' ? null : next);
              }}
              options={[
                { value: '', label: t(m.section.noVariant) },
                ...actions.variants.map((variant) => ({
                  value: variant,
                  label: humanize(variant),
                })),
              ]}
            />
          </div>
        ) : null}
        <FieldList
          specs={specs}
          values={currentValues(section, editor.edits)}
          disabled={!allowed.can.write}
          problems={editor.problems.byNode[section.id] ?? {}}
          env={env}
          onChange={(key, value) => {
            editor.setField(section, key, value);
          }}
        />
        {Object.keys(specs).length === 0 && !arrangement && !look && actions.slots.length === 0 ? (
          <p className="text-muted-fg text-sm">{t(m.section.empty)}</p>
        ) : null}
      </Card>
      {actions.slots.map((slot) => (
        <SlotCard
          key={slot.key}
          slot={slot}
          section={section}
          allowed={allowed}
          editor={editor}
          env={env}
        />
      ))}
      {(section.unplaced ?? []).length === 0 ? null : (
        <UnplacedCard
          section={section}
          actions={actions}
          allowed={allowed}
          editor={editor}
          env={env}
        />
      )}
    </div>
  );
}

function SlotCard({
  slot,
  section,
  allowed,
  editor,
  env,
}: Omit<Props, 'actions'> & { slot: SectionActions['slots'][number] }) {
  const t = useT();
  const [replacing, setReplacing] = useState<{ type: string | null } | null>(null);
  const block: BlockNode | undefined = section.slots[slot.key];
  const nameOf = (type: string) => labelText(allowed.block_types[type]?.label, env.language, type);
  // The type in place stays listed even when it is retired and no longer accepted.
  const types = [...new Set([...(block ? [block.type] : []), ...slot.accepts])];
  const put = (type: string | null) => {
    void editor.setSlot(section.id, slot.key, { type });
  };
  const slotName = humanize(slot.key);
  return (
    <Card title={t(m.section.slot, { name: slotName })}>
      {allowed.can.structure ? (
        <Select
          className="max-w-72"
          aria-label={`${t(m.section.slotType)}: ${slotName}`}
          value={block?.type ?? ''}
          disabled={editor.busy}
          onValueChange={(next) => {
            const type = next === '' ? null : next;
            if (block && Object.keys(currentValues(block, editor.edits)).length > 0) {
              setReplacing({ type });
            } else put(type);
          }}
          options={[
            { value: '', label: t(m.section.slotEmpty) },
            ...types.map((type) => ({ value: type, label: nameOf(type) })),
          ]}
        />
      ) : (
        <p className="text-sm">{block ? nameOf(block.type) : t(m.section.slotEmpty)}</p>
      )}
      {slot.required && !block ? (
        <p className="text-warn-fg text-xs">{t(m.section.slotRequired)}</p>
      ) : null}
      {block ? (
        <FieldList
          // Another block starts with fresh inputs.
          key={block.id}
          specs={fieldsOf(allowed.block_types[block.type]?.fields)}
          values={currentValues(block, editor.edits)}
          disabled={!allowed.can.write}
          problems={editor.problems.byNode[block.id] ?? {}}
          env={env}
          onChange={(key, value) => {
            editor.setField(block, key, value);
          }}
        />
      ) : null}
      <ConfirmDialog
        open={replacing !== null}
        onOpenChange={(open) => {
          if (!open) setReplacing(null);
        }}
        title={t(m.section.replaceTitle)}
        body={t(m.section.replaceBody, { name: block ? nameOf(block.type) : '' })}
        confirmLabel={t(m.section.replaceConfirm)}
        destructive
        onConfirm={() => {
          if (replacing) put(replacing.type);
        }}
      />
    </Card>
  );
}

/** Blocks an arrangement has no place for: put one into a place that accepts it, or delete it. */
function UnplacedCard({ section, actions, allowed, editor, env }: Props) {
  const t = useT();
  return (
    <Card title={t(m.section.unplaced)} description={t(m.section.unplacedHelp)}>
      <ul className="flex flex-col gap-1">
        {(section.unplaced ?? []).map((block) => {
          const slots = actions.slots.filter((slot) => slot.accepts.includes(block.type));
          return (
            <li key={block.id} className="flex flex-wrap items-center gap-2 text-sm">
              <span className="min-w-0 flex-1 truncate">
                {labelText(allowed.block_types[block.type]?.label, env.language, block.type)}
              </span>
              {allowed.can.structure ? (
                <>
                  {slots.length === 0 ? null : (
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <Button size="sm" disabled={editor.busy}>
                          {t(m.section.place)}
                        </Button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent>
                        {slots.map((slot) => (
                          <DropdownMenuItem
                            key={slot.key}
                            onSelect={() =>
                              void editor.setSlot(section.id, slot.key, {
                                unplaced_node_id: block.id,
                              })
                            }
                          >
                            {t(m.section.putInto, { slot: humanize(slot.key) })}
                          </DropdownMenuItem>
                        ))}
                      </DropdownMenuContent>
                    </DropdownMenu>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={editor.busy}
                    onClick={() => void editor.removeNode(block.id)}
                  >
                    {t(m.section.deleteBlock)}
                  </Button>
                </>
              ) : null}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
