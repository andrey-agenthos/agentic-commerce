import { CallFailed, type Call } from './payment';

type Option = { id: string; requires_phone: boolean; is_selected: boolean };

/**
 * §8.4.1: an address with exactly one delivery method takes it, so the shopper has nothing to
 * choose. When that fails the method stays in the list for the shopper.
 */
export async function chooseOnlyMethod(
  call: Call,
  checkoutPath: string,
  phone: string | null,
): Promise<void> {
  try {
    const { options } = await call<{ options: Option[] }>(
      'GET',
      `${checkoutPath}/delivery-options`,
      undefined,
    );
    const only = options.length === 1 ? options[0] : undefined;
    if (only === undefined || only.is_selected || (only.requires_phone && phone === null)) return;
    await call('POST', `${checkoutPath}/delivery`, {
      option_id: only.id,
      ...(only.requires_phone ? { phone } : {}),
    });
  } catch (error) {
    if (!(error instanceof CallFailed)) throw error;
  }
}
