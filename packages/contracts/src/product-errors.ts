import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F07 §9.8 error catalog as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.
// Codes that F06 owns (VARIANT_SELECTION_INCOMPLETE, DUPLICATE_VARIANT_COMBINATION,
// REQUIRED_ATTRIBUTES_MISSING, ATTRIBUTE_NOT_IN_PRODUCT_TYPE) are in `attribute-errors.ts`.

export const PRODUCT_ERRORS = {
  DIGITAL_CONTENT_MISSING: {
    status: 422,
    message: defineMessage({
      key: 'errors.DIGITAL_CONTENT_MISSING',
      source: 'A digital product needs its downloadable content before it can be sold.',
      description:
        'Message of the products and variants error code DIGITAL_CONTENT_MISSING, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DIGITAL_CONTENT_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.DIGITAL_CONTENT_NOT_ALLOWED',
      source: 'Only variants of digital products can have downloadable content.',
      description:
        'Message of the products and variants error code DIGITAL_CONTENT_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  BUNDLE_HAS_NO_COMPONENTS: {
    status: 422,
    message: defineMessage({
      key: 'errors.BUNDLE_HAS_NO_COMPONENTS',
      source: 'A bundle needs at least one component before it can be sold.',
      description:
        'Message of the products and variants error code BUNDLE_HAS_NO_COMPONENTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  LAST_VARIANT: {
    status: 409,
    message: defineMessage({
      key: 'errors.LAST_VARIANT',
      source: 'The last variant of a product cannot be deleted; delete the product instead.',
      description:
        'Message of the products and variants error code LAST_VARIANT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VARIANTS_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VARIANTS_REQUIRED',
      source:
        'This product type has variant selection attributes, so at least one variant is required.',
      description:
        'Message of the products and variants error code VARIANTS_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRODUCT_TYPE_HAS_NO_VARIANTS: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRODUCT_TYPE_HAS_NO_VARIANTS',
      source: 'This product type does not allow more than one variant.',
      description:
        'Message of the products and variants error code PRODUCT_TYPE_HAS_NO_VARIANTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_GTIN: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_GTIN',
      source: 'The barcode is not a valid GTIN.',
      description:
        'Message of the products and variants error code INVALID_GTIN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_ISBN: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_ISBN',
      source: 'The ISBN is not valid.',
      description:
        'Message of the products and variants error code INVALID_ISBN, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_QUANTITY_LIMITS: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_QUANTITY_LIMITS',
      source: 'The quantity limits are inconsistent.',
      description:
        'Message of the products and variants error code INVALID_QUANTITY_LIMITS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  RESTORE_WINDOW_EXPIRED: {
    status: 410,
    message: defineMessage({
      key: 'errors.RESTORE_WINDOW_EXPIRED',
      source: 'The product was deleted too long ago to be restored.',
      description:
        'Message of the products and variants error code RESTORE_WINDOW_EXPIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRIMARY_CATEGORY_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRIMARY_CATEGORY_REQUIRED',
      source: 'A primary category is required to publish this product.',
      description:
        'Message of the products and variants error code PRIMARY_CATEGORY_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRODUCT_NOT_IN_CHANNEL: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRODUCT_NOT_IN_CHANNEL',
      source: 'The product is not listed in this channel.',
      description:
        'Message of the products and variants error code PRODUCT_NOT_IN_CHANNEL, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CURRENCY_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.CURRENCY_MISMATCH',
      source: 'The currency does not match the channel currency.',
      description:
        'Message of the products and variants error code CURRENCY_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  READ_ONLY_FIELD: {
    status: 422,
    message: defineMessage({
      key: 'errors.READ_ONLY_FIELD',
      source: 'This field cannot be set through this operation.',
      description:
        'Message of the products and variants error code READ_ONLY_FIELD, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_MEDIA_ROLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_MEDIA_ROLE',
      source: 'The asset cannot be used in this role, or the role is full.',
      description:
        'Message of the products and variants error code INVALID_MEDIA_ROLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MEDIA_NOT_IN_PRODUCT: {
    status: 422,
    message: defineMessage({
      key: 'errors.MEDIA_NOT_IN_PRODUCT',
      source: 'The media belongs to a different product.',
      description:
        'Message of the products and variants error code MEDIA_NOT_IN_PRODUCT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MEDIA_LIMIT_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.MEDIA_LIMIT_EXCEEDED',
      source: 'The media limit has been reached.',
      description:
        'Message of the products and variants error code MEDIA_LIMIT_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CUSTOM_AMOUNT_BOUNDS_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.CUSTOM_AMOUNT_BOUNDS_REQUIRED',
      source: 'An open-amount variant needs a minimum and a maximum amount.',
      description:
        'Message of the products and variants error code CUSTOM_AMOUNT_BOUNDS_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  AXES_MUST_COVER_SELECTION_ATTRIBUTES: {
    status: 422,
    message: defineMessage({
      key: 'errors.AXES_MUST_COVER_SELECTION_ATTRIBUTES',
      source: 'The axes must be exactly the selection attributes of the product type.',
      description:
        'Message of the products and variants error code AXES_MUST_COVER_SELECTION_ATTRIBUTES, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SKU_CONFLICT: {
    status: 409,
    message: defineMessage({
      key: 'errors.SKU_CONFLICT',
      source: 'A generated SKU already exists.',
      description:
        'Message of the products and variants error code SKU_CONFLICT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INVALID_TEMPLATE: {
    status: 422,
    message: defineMessage({
      key: 'errors.INVALID_TEMPLATE',
      source: 'The template has an unknown token or renders nothing.',
      description:
        'Message of the products and variants error code INVALID_TEMPLATE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  PRODUCT_KIND_CHANGE_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.PRODUCT_KIND_CHANGE_NOT_ALLOWED',
      source: 'A product cannot change to a product type of this kind.',
      description:
        'Message of the products and variants error code PRODUCT_KIND_CHANGE_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_VARIANTS_FOR_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_VARIANTS_FOR_TYPE',
      source: 'The new product type allows one variant, but the product has more.',
      description:
        'Message of the products and variants error code TOO_MANY_VARIANTS_FOR_TYPE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type ProductErrorCode = keyof typeof PRODUCT_ERRORS;

/** A domain error of F07 §9.8: its own status and message key. */
export function productError(
  code: ProductErrorCode,
  field?: string,
  details?: Record<string, unknown>,
): ApiError {
  const entry = PRODUCT_ERRORS[code];
  return new ApiError(
    {
      code,
      message: entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}
