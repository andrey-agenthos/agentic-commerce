import 'reflect-metadata';
import { configureDatabase } from '@commerce/db';
import { createApp } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
configureDatabase({
  appUrl: config.databaseUrlApp,
  ...(config.databaseUrlPlatform !== undefined && { platformUrl: config.databaseUrlPlatform }),
  applicationName: 'api',
});
const app = await createApp(config);
await app.listen(config.port, config.host);
