/** The environment's part of the address, for links made below any of its routes. */
export const environmentParams = (params: {
  orgSlug?: string;
  storeSlug?: string;
  envSlug?: string;
}) => ({
  orgSlug: params.orgSlug ?? '',
  storeSlug: params.storeSlug ?? '',
  envSlug: params.envSlug ?? '',
});
