// Public surface of the media module for later F09 slices and for other modules' ports.
export { createAsset, updateAssetRow, type NewAsset } from './assets.js';
export { refreshFolderStats } from './folders.js';
export { provisionMedia } from './provisioning.js';
export { MediaModule, type MediaModuleOptions } from './media.module.js';
export type { MediaDependencies, MediaLocales, MediaUsages } from './ports.js';
export { lookupAssetFacts } from './lookup.js';
