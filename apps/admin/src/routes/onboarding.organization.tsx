import { createFileRoute } from '@tanstack/react-router';
import { CreateOrganizationForm } from '../features/organizations';

export const Route = createFileRoute('/onboarding/organization')({
  component: CreateOrganizationForm,
});
