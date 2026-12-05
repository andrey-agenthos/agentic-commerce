import 'reflect-metadata';
import { configureDatabase } from '@commerce/db';
import { createWorker } from './app.js';
import { loadConfig } from './config.js';

const config = loadConfig();
configureDatabase({
  appUrl: config.databaseUrlApp,
  platformUrl: config.databaseUrlPlatform,
  applicationName: 'worker',
});
await createWorker(config);
