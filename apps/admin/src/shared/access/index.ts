export { AccessProvider, useAccess } from './access-provider';
export { Gate, type GateControlProps } from './gate';
export { EditOnly, EditableValue, WriteScope, useReadOnly } from './read-only';
export {
  ENABLED,
  HIDDEN,
  decideAccess,
  isReadOnly,
  type AccessDecision,
  type AccessRule,
  type DisabledReason,
} from './rules';
