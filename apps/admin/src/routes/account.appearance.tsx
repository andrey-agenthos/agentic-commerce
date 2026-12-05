import { createFileRoute } from '@tanstack/react-router';
import { AppearancePage } from '../features/account';

export const Route = createFileRoute('/account/appearance')({
  component: AppearancePage,
});
