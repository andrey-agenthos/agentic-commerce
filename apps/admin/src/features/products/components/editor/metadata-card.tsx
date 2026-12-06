import { useFormContext } from 'react-hook-form';
import { Card, MetadataEditor } from '../../../../shared/form';
import { useT } from '../../../../shared/i18n';
import { editorMessages as m } from '../../lib/editor-messages';

/** Public and private key-value metadata (§12.3.7). */
export function MetadataCard() {
  const t = useT();
  const { control } = useFormContext();
  return (
    <Card
      title={t(m.cards.metadata)}
      control={control}
      fields={['metadata', 'private_metadata']}
      collapsible
    >
      <MetadataEditor control={control} name="metadata" label={m.fields.publicMetadata} />
      <MetadataEditor control={control} name="private_metadata" label={m.fields.privateMetadata} />
    </Card>
  );
}
