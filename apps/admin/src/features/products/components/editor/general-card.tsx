import { useController, useFormContext } from 'react-hook-form';
import { useReadOnly } from '../../../../shared/access';
import { Card } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { RichTextEditor } from '../../../../shared/inputs';
import { editorMessages as m } from '../../lib/editor-messages';
import { TextField } from './fields';

const MAX_DESCRIPTION_BYTES = 512 * 1024;

/** Name, short description and the rich-text description (F07 §12.3.1). */
export function GeneralCard() {
  const t = useT();
  const readOnly = useReadOnly();
  const { control } = useFormContext();
  const description = useController({ name: 'description', control });
  return (
    <Card
      title={t(m.cards.general)}
      control={control}
      fields={['name', 'short_description', 'description']}
    >
      <TextField name="name" label={t(m.fields.name)} max={250} warnAt={200} />
      <TextField
        name="short_description"
        label={t(m.fields.shortDescription)}
        max={500}
        multiline
      />
      <div className="flex flex-col gap-1">
        <RichTextEditor
          label={t(m.fields.description)}
          value={(description.field.value as Parameters<typeof RichTextEditor>[0]['value']) ?? null}
          onChange={description.field.onChange}
          readOnly={readOnly}
          maxBytes={MAX_DESCRIPTION_BYTES}
        />
      </div>
    </Card>
  );
}
