import { createDraftModeRoute } from '@commerce/sdk-storefront/next';
import { draftMode } from 'next/headers';

// The client's preview URL template points here: /api/draft?path={path}&token={token} (F27.7).
export const GET = createDraftModeRoute({ draftMode });
