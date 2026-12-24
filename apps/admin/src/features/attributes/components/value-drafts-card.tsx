import { Plus, X } from 'lucide-react';
import { useId, useState, type KeyboardEvent } from 'react';
import { useController, useFieldArray, useFormContext } from 'react-hook-form';
import { Card } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { Button, ColorPicker, Input } from '../../../shared/ui';
import { MAX_DRAFTS } from '../hooks/use-attribute-creator';
import { slugOf } from '../lib/attribute-form';
import { isBlankDraft, type CreateValues } from '../lib/create-form';
import { attributesMessages as m } from '../lib/messages';
import { BulkAddDialog } from './bulk-add-dialog';

const BLANK = { name: '', swatch_hex: '' };

function DraftRow({
  index,
  swatch,
  onNext,
  onRemove,
}: {
  index: number;
  swatch: boolean;
  onNext: () => void;
  onRemove: () => void;
}) {
  const t = useT();
  const id = useId();
  const { control } = useFormContext<CreateValues>();
  const name = useController({ control, name: `values.${index}.name` });
  const hex = useController({ control, name: `values.${index}.swatch_hex` });
  const number = index + 1;
  const error =
    name.fieldState.error?.message ?? (swatch ? hex.fieldState.error?.message : undefined);
  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (name.field.value.trim() !== '') onNext();
    } else if (event.key === 'Backspace' && name.field.value === '') {
      event.preventDefault();
      onRemove();
    }
  };
  return (
    <li className="flex flex-col gap-1">
      <div className="flex items-center gap-2">
        {swatch ? (
          <ColorPicker
            className="w-36 shrink-0"
            label={t(m.drafts.color, { number })}
            aria-label={t(m.drafts.color, { number })}
            value={hex.field.value}
            onChange={hex.field.onChange}
            invalid={hex.fieldState.error !== undefined}
          />
        ) : null}
        <Input
          {...name.field}
          maxLength={255}
          aria-label={t(m.drafts.row, { number })}
          aria-invalid={name.fieldState.error ? true : undefined}
          aria-describedby={error ? `${id}-error` : undefined}
          onKeyDown={onKeyDown}
        />
        <span className="text-muted-fg w-1/4 shrink-0 truncate font-mono text-xs">
          {slugOf(name.field.value)}
        </span>
        <Button
          size="icon"
          variant="ghost"
          aria-label={t(m.drafts.remove, { number })}
          onClick={onRemove}
        >
          <X aria-hidden="true" className="size-4" />
        </Button>
      </div>
      {error ? (
        <p id={`${id}-error`} role="alert" className="text-bad-fg text-xs">
          {error}
        </p>
      ) : null}
    </li>
  );
}

/** The values to create with the attribute (F06 §12.2): typed one after another or pasted. */
export function ValueDraftsCard({ swatch }: { swatch: boolean }) {
  const t = useT();
  const { control, getValues, setFocus } = useFormContext<CreateValues>();
  const { fields, append, insert, remove } = useFieldArray({ control, name: 'values' });
  const [bulkOpen, setBulkOpen] = useState(false);
  const full = fields.length >= MAX_DRAFTS;
  const existing = new Set(
    bulkOpen ? getValues('values').map((draft) => draft.name.trim().toLowerCase()) : [],
  );
  const addAt = (index: number) => {
    if (full) return;
    insert(index, BLANK, { focusName: `values.${index}.name` });
  };
  return (
    <Card
      title={t(m.cards.values)}
      control={control as never}
      fields={['values']}
      actions={
        <span className="flex items-center gap-2">
          <Button
            size="sm"
            onClick={() => {
              setBulkOpen(true);
            }}
          >
            {t(m.values.bulkAdd)}
          </Button>
          <Button
            size="sm"
            disabled={full}
            onClick={() => {
              addAt(fields.length);
            }}
          >
            <Plus aria-hidden="true" className="size-4" />
            {t(m.values.add)}
          </Button>
        </span>
      }
    >
      {fields.length === 0 ? (
        <p className="text-muted-fg py-4 text-center text-sm">{t(m.values.empty)}</p>
      ) : (
        <ol className="flex flex-col gap-2">
          {fields.map((field, index) => (
            <DraftRow
              key={field.id}
              index={index}
              swatch={swatch}
              onNext={() => {
                addAt(index + 1);
              }}
              onRemove={() => {
                remove(index);
                if (index > 0) setFocus(`values.${index - 1}.name`);
              }}
            />
          ))}
        </ol>
      )}
      <BulkAddDialog
        swatch={swatch}
        existing={existing}
        open={bulkOpen}
        onOpenChange={setBulkOpen}
        onAdd={(items) => {
          // Rows that were opened and left empty make way for the pasted ones.
          remove(
            getValues('values').flatMap((draft, index) => (isBlankDraft(draft) ? [index] : [])),
          );
          append(
            items.map((item) => ({ name: item.name, swatch_hex: item.swatch_hex ?? '' })),
            { shouldFocus: false },
          );
        }}
      />
    </Card>
  );
}
