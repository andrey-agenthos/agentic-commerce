import { QueryClient } from '@tanstack/react-query';
import { RouterProvider } from '@tanstack/react-router';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createApiOptions } from './app/api';
import { Providers } from './app/providers';
import { createAppRouter } from './app/router';
import './styles/app.css';

const queryClient = new QueryClient();
const router = createAppRouter({ queryClient, api: createApiOptions() });

const root = document.getElementById('root');
if (!root) throw new Error('The #root element is missing from index.html.');

createRoot(root).render(
  <StrictMode>
    <Providers queryClient={queryClient}>
      <RouterProvider router={router} />
    </Providers>
  </StrictMode>,
);
