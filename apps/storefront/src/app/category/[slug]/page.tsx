import { Zone } from '../../../components/zone';
import { readPageLayout } from '../../../lib/layout';

export const dynamic = 'force-dynamic';

export default async function CategoryPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await readPageLayout({ type: 'category', slug });
  return (
    <>
      <Zone page={page} template="category" zone="top" />
      <Zone page={page} template="category" zone="below_grid" />
    </>
  );
}
