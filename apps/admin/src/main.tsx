import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiOptions } from './app/api';
import { Providers } from './app/providers';
import { createQueryClient } from './app/query-client';
import { createAppRouter } from './app/router';
import { I18nRuntime, fetchCatalogSource } from './shared/i18n';
import './styles/app.css';

const queryClient = createQueryClient();
const i18n = new I18nRuntime({
  source: fetchCatalogSource(),
  allowDebug: import.meta.env.DEV,
});
const router = createAppRouter({ queryClient, api: createApiOptions() });

const root = document.getElementById('root');
if (!root) throw new Error('The #root element is missing from index.html.');

createRoot(root).render(
  <StrictMode>
    <Providers queryClient={queryClient} i18n={i18n}>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
