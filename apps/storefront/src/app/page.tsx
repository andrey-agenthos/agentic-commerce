import { Zone } from '../components/zone';
import { readPageLayout } from '../lib/layout';

// Layouts are read per request (draft mode, publishable key at runtime); the build never fetches.
export const dynamic = 'force-dynamic';

export default async function HomePage() {
  const page = await readPageLayout({ type: 'home' });
  return (
    <>
      <Zone page={page} template="home" zone="top" />
      <Zone page={page} template="home" zone="body" />
    </>
  );
}
