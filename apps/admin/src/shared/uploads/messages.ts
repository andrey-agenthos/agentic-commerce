import { defineMessage } from '../i18n';

const m = (key: string, source: string) => defineMessage({ key: `media.uploads.${key}`, source });

/** The upload queue panel and the pre-check of the upload modal (F09 §12.3). */
export const uploadMessages = {
  panel: m('panel', 'Uploads'),
  summary: m('summary', '{done} of {total} uploaded'),
  expand: m('expand', 'Show uploads'),
  collapse: m('collapse', 'Hide uploads'),
  clear: m('clear', 'Clear finished'),
  pause: m('pause', 'Pause {name}'),
  resume: m('resume', 'Resume {name}'),
  cancel: m('cancel', 'Cancel {name}'),
  retry: m('retry', 'Retry {name}'),
  useExisting: m('use_existing', 'Use existing'),
  keepBoth: m('keep_both', 'Upload anyway'),
  duplicate: m('duplicate', 'Already in the library'),
  speed: m('speed', '{speed}/s · {eta} left'),
  states: {
    queued: m('state.queued', 'Queued'),
    hashing: m('state.hashing', 'Checking'),
    uploading: m('state.uploading', 'Uploading'),
    paused: m('state.paused', 'Paused'),
    processing: m('state.processing', 'Processing'),
    duplicate: m('state.duplicate', 'Duplicate'),
    ready: m('state.ready', 'Ready'),
    failed: m('state.failed', 'Failed'),
    canceled: m('state.canceled', 'Canceled'),
  },
  errors: {
    TRANSFER: m('error.transfer', 'The file could not be sent. Check the connection and retry.'),
    TOO_LARGE: m('error.too_large', 'This file is {size}; the maximum for {kind} is {max}.'),
    TYPE: m('error.type', 'This file type is not allowed.'),
    EMPTY: m('error.empty', 'The file is empty.'),
    generic: m('error.generic', 'The upload failed ({code}).'),
  },
  kinds: {
    image: m('kind.image', 'images'),
    video: m('kind.video', 'videos'),
    audio: m('kind.audio', 'audio'),
    document: m('kind.document', 'documents'),
    model_3d: m('kind.model_3d', '3D models'),
    other: m('kind.other', 'other files'),
  },
};
