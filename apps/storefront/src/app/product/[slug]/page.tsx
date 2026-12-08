import { Zone } from '../../../components/zone';
import { readPageLayout } from '../../../lib/layout';

export const dynamic = 'force-dynamic';

export default async function ProductPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const page = await readPageLayout({ type: 'product', slug });
  return <Zone page={page} template="product" zone="below_details" />;
}
