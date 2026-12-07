import type { Attribute } from '@commerce/contracts';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useFormat, useT } from '../../../../shared/i18n';
import { Button, Popover, Sheet, Tooltip, cn } from '../../../../shared/ui';
import { choiceOptionsQuery } from '../../api/queries';
import { rendererMessages as m } from '../../lib/renderer/messages';
import { resolvePaste } from '../../lib/renderer/paste';
import { displayDraft, isChoice, type AttributeDraft } from '../../lib/renderer/value';
import { AttributeEditor, type EditorContext } from './editors';

type AttributeCellProps = {
  attribute: Attribute;
  draft: AttributeDraft;
  onChange: (draft: AttributeDraft) => void;
  context: EditorContext;
  readOnly?: boolean;
};

/**
 * Compact (datagrid) mode (F06 §12.4.4): the cell shows the display value; double-click or Enter
 * opens the same editor in a popover (rich text and file in a side sheet); pasted text resolves to
 * a value or marks the cell red with the reason.
 */
export function AttributeCell({
  attribute,
  draft,
  onChange,
  context,
  readOnly = false,
}: AttributeCellProps) {
  const t = useT();
  const format = useFormat();
  const [open, setOpen] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  const choices = useQuery({
    ...choiceOptionsQuery(context.client, context.client.environmentId, attribute.id, ''),
    enabled: isChoice(attribute.input_type) || attribute.input_type === 'boolean',
  });
  const booleanWords = {
    yes: choices.data?.items.find((value) => value.slug === 'true')?.name ?? t(m.yes),
    no: choices.data?.items.find((value) => value.slug === 'false')?.name ?? t(m.no),
  };
  const shown =
    displayDraft(
      attribute,
      draft,
      { date: (iso) => format.date(iso), dateTime: (iso) => format.dateTime(iso) },
      booleanWords,
    ) || t(m.emptyValue);
  if (readOnly) return <span className="truncate text-sm">{shown}</span>;

  const trigger = (
    <Button
      variant="ghost"
      size="sm"
      aria-label={t(m.edit, { name: attribute.name })}
      aria-invalid={pasteError === null ? undefined : true}
      className={cn(
        'w-full justify-start truncate',
        pasteError !== null && 'border-bad-dot border',
      )}
      onClick={(event) => {
        // A single click selects the cell; double-click (detail 2) or Enter opens the editor.
        if (event.detail === 0 || event.detail >= 2) setOpen(true);
      }}
      onPaste={(event) => {
        event.preventDefault();
        const text = event.clipboardData.getData('text/plain');
        const result = resolvePaste(
          attribute,
          text,
          (choices.data?.items ?? []).map((value) => ({
            id: value.id,
            name: value.name,
            slug: value.slug,
            hex: value.swatch?.hex ?? null,
          })),
          booleanWords,
        );
        if (result.ok) {
          setPasteError(null);
          onChange(result.draft);
        } else {
          setPasteError(
            t(result.reason === 'unresolved' ? m.pasteUnresolved : m.pasteInvalid, {
              text: result.text,
              attribute: attribute.name,
            }),
          );
        }
      }}
    >
      {shown}
    </Button>
  );
  const editor = (
    <AttributeEditor
      attribute={attribute}
      draft={draft}
      id={`cell-${attribute.id}`}
      label={attribute.name}
      invalid={false}
      compact
      context={context}
      onBlur={() => undefined}
      onChange={(next) => {
        setPasteError(null);
        onChange(next);
      }}
    />
  );
  const cell =
    pasteError === null ? (
      trigger
    ) : (
      <Tooltip content={pasteError}>
        <span className="block">{trigger}</span>
      </Tooltip>
    );
  if (attribute.input_type === 'rich_text' || attribute.input_type === 'file') {
    return (
      <>
        {cell}
        <Sheet open={open} onOpenChange={setOpen} title={attribute.name}>
          {editor}
        </Sheet>
      </>
    );
  }
  return (
    <Popover open={open} onOpenChange={setOpen} trigger={cell}>
      {editor}
    </Popover>
  );
}
