import type { ApiClientOptions } from '@commerce/api-client';
import type { Attribute } from '@commerce/contracts';
import { hasValues } from '../lib/input-types';
import { EditorCard, GeneralCard, SearchCard, ValidationCard } from './attribute-cards';
import { MetadataCard } from './metadata-card';
import { ValuesCard } from './values-card';

type AttributeFormCardsProps = {
  client: ApiClientOptions;
  environmentId: string;
  attribute: Attribute;
  groups: readonly { id: string; name: string }[];
  canWrite: boolean;
  canDelete: boolean;
  /** Values save on their own; the form takes the attribute's new version. */
  onValuesChanged: () => Promise<void>;
  metadataOpen?: boolean;
  /** On the attribute's page, next to its actions menu. */
  hasMenu?: boolean;
};

/** The attribute's form (F06 §12.3), the same on its page and in the dialog over another page. */
export function AttributeFormCards({
  client,
  environmentId,
  attribute,
  groups,
  canWrite,
  canDelete,
  onValuesChanged,
  metadataOpen = false,
  hasMenu = false,
}: AttributeFormCardsProps) {
  return (
    <>
      <GeneralCard
        attribute={attribute}
        hasMenu={hasMenu}
        groups={groups.map((entry) => ({ value: entry.id, label: entry.name }))}
      />
      {hasValues(attribute.input_type) ? (
        <ValuesCard
          client={client}
          environmentId={environmentId}
          attribute={attribute}
          canWrite={canWrite}
          canDelete={canDelete}
          onChanged={onValuesChanged}
        />
      ) : null}
      <EditorCard />
      <ValidationCard type={attribute.input_type} />
      <SearchCard type={attribute.input_type} />
      <MetadataCard startOpen={metadataOpen} />
    </>
  );
}
