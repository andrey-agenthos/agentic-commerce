import { useState } from 'react';
import { useFormContext } from 'react-hook-form';
import { Card, MetadataEditor } from '../../../shared/form';
import { useT } from '../../../shared/i18n';
import { attributesMessages as m } from '../lib/messages';

/** Public and private metadata at the end of the page, closed until needed (F06 §12.3). */
export function MetadataCard({ startOpen = false }: { startOpen?: boolean }) {
  const t = useT();
  const { control } = useFormContext();
  const [collapsed, setCollapsed] = useState(!startOpen);
  return (
    <Card
      title={t(m.cards.metadata)}
      control={control}
      fields={['metadata', 'private_metadata']}
      collapsed={collapsed}
      onCollapsedChange={setCollapsed}
    >
      <MetadataEditor control={control} name="metadata" label={m.metadata.public} />
      <MetadataEditor control={control} name="private_metadata" label={m.metadata.private} />
    </Card>
  );
}
