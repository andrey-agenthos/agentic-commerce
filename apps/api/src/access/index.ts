export { AccessModule } from './access.module.js';
export { authorize, can, type AuthorizeRequest } from './authorize.js';
export { allowedChannels, channelPredicate, channelScopeOf } from './channels.js';
export {
  ALL,
  EMPTY_GRANT,
  computeGrant,
  covers,
  type AssignmentRow,
  type ChannelScope,
  type Grant,
  type GrantContext,
} from './grant.js';
export { ORGANIZATION_HEADER, OrganizationContextAuthenticator } from './organization-context.js';
export { AccessResolver } from './resolver.js';
export { OrgAccessEvaluator, type OrgAccessRequest } from './org-access.js';
