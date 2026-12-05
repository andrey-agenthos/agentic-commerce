import { createFileRoute } from '@tanstack/react-router';
import { TokensPage } from '../features/account';

export const Route = createFileRoute('/account/tokens')({
  component: TokensPage,
});
