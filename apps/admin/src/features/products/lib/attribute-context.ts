import type { ApiClientOptions } from '@commerce/api-client';
import type { EditorContext } from '../../attributes';
import { can } from '../../dashboard';

type Permissions = Parameters<typeof can>[0];

/** The attribute editors need the type and the definitions; without both the cards show a count. */
export const canReadAttributes = (permissions: Permissions) =>
  can(permissions, 'attributes:read') && can(permissions, 'product_types:read');

/** What the attribute editors need besides their value: who may add and manage values. */
export function attributeContext(
  client: ApiClientOptions & { environmentId: string },
  timeZone: string,
  permissions: Permissions,
): EditorContext {
  return {
    client,
    timeZone,
    // F06 §5.13.1: the attribute names the permission; products:write unless it says otherwise.
    canCreateValues: (attribute) =>
      can(
        permissions,
        attribute.input_config['inline_values_require_permission'] === 'attributes:write'
          ? 'attributes:write'
          : 'products:write',
      ),
    manageValues: can(permissions, 'attributes:write')
      ? { canDelete: can(permissions, 'attributes:delete') }
      : undefined,
  };
}
