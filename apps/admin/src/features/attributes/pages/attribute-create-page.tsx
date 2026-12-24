import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useWatch } from 'react-hook-form';
import { DetailForm, DetailLayout } from '../../../shared/form';
import { useT, type MessageDescriptor } from '../../../shared/i18n';
import { PageHeader } from '../../../shared/ui';
import { attributeGroupsQuery } from '../api/queries';
import { CreateGeneralCard, UsedForCard } from '../components/create-cards';
import { MetadataCard } from '../components/metadata-card';
import { PropertiesCard } from '../components/properties-card';
import { ValueDraftsCard } from '../components/value-drafts-card';
import { useAttributeCreator } from '../hooks/use-attribute-creator';
import { isChoiceType, type AttributeKind, type InputType } from '../lib/input-types';
import { attributesMessages as m } from '../lib/messages';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/attributes/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

const noLabel = (): MessageDescriptor => m.cards.general;

function AttributeCreator({ kind, type: initial }: { kind: AttributeKind; type: InputType }) {
  const t = useT();
  const router = useRouter();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data: groups } = useSuspenseQuery(attributeGroupsQuery(api, environmentId));
  const creator = useAttributeCreator({ client: { ...api, environmentId }, kind, type: initial });
  const type = useWatch({ control: creator.form.control, name: 'input_type' });

  // The unsaved-changes guard reads the rendered form: leave once the saved state is on screen.
  const createdId = creator.loaded.id;
  useEffect(() => {
    if (createdId === '') return;
    void router.navigate({
      to: '/$orgSlug/$storeSlug/$envSlug/attributes/$attributeId',
      params: { orgSlug, storeSlug, envSlug, attributeId: createdId },
      search: {},
    });
  }, [createdId, router, orgSlug, storeSlug, envSlug]);

  return (
    <DetailForm
      detail={creator}
      mode="create"
      writePermission="attributes:write"
      entity={t(m.detail.entity)}
      labelOf={noLabel}
    >
      <DetailLayout
        header={null}
        main={
          <>
            <CreateGeneralCard
              groups={groups.items.map((entry) => ({ value: entry.id, label: entry.name }))}
            />
            {isChoiceType(type) ? <ValueDraftsCard swatch={type === 'swatch'} /> : null}
            <MetadataCard />
          </>
        }
        rail={
          <>
            <UsedForCard />
            <PropertiesCard type={type} />
          </>
        }
      />
    </DetailForm>
  );
}

/** `/attributes/new` (F06 §12.2): everything on one page, `?type=` and `?kind=` preselect. */
export function AttributeCreatePage() {
  const t = useT();
  const search = route.useSearch();
  const kind = search.kind ?? 'product_type';
  const type = search.type ?? 'dropdown';
  return (
    <>
      <PageHeader title={t(m.create)} />
      <AttributeCreator key={`${kind}:${type}`} kind={kind} type={type} />
    </>
  );
}
