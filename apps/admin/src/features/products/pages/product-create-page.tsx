import { useSuspenseQuery } from '@tanstack/react-query';
import { getRouteApi, useRouter } from '@tanstack/react-router';
import { productTypeQuery } from '../api/queries';
import { ProductTypePicker } from '../components/product-type-picker';
import { draftProduct } from '../lib/product-form';
import { ProductEditor } from './product-editor-page';

const route = getRouteApi('/$orgSlug/$storeSlug/$envSlug/products/new');
const storeRoute = getRouteApi('/$orgSlug/$storeSlug/$envSlug');

function CreateEditor({ type }: { type: string }) {
  const router = useRouter();
  const { environmentId } = storeRoute.useRouteContext();
  const { api } = router.options.context;
  const { data } = useSuspenseQuery(productTypeQuery(api, environmentId, type));
  return (
    <ProductEditor
      key={data.id}
      mode="create"
      product={draftProduct(
        { id: data.id, name: data.name, kind: data.kind, has_variants: data.has_variants },
        '',
      )}
    />
  );
}

/** `/products/new`: step 1 picks the product type, step 2 is the editor in create mode (§12.2). */
export function ProductCreatePage() {
  const router = useRouter();
  const { type } = route.useSearch();
  const navigate = route.useNavigate();
  const { orgSlug, storeSlug, envSlug } = route.useParams();
  const { environmentId } = storeRoute.useRouteContext();
  if (type) return <CreateEditor type={type} />;
  return (
    <ProductTypePicker
      environmentId={environmentId}
      onPick={(id) => {
        void navigate({ search: { type: id } });
      }}
      onCancel={() => {
        void router.navigate({ href: `/${orgSlug}/${storeSlug}/${envSlug}/products` });
      }}
    />
  );
}
