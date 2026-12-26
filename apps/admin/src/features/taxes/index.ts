// The public surface of the taxes feature (FE-02).
export { TaxesPage } from './pages/taxes-page';
export { taxClassesQuery, taxRatesQuery } from './api/queries';
export { CustomerExemptionsCard } from './components/customer-exemptions-card';
export { taxesSearchSchema } from './lib/search';
export { taxMessages } from './lib/messages';
import './lib/channel-tab';
