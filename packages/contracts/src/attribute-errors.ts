import { defineMessage, type MessageDescriptor } from '@commerce/messages';
import { ApiError } from './errors.js';

// F06 §9.6 error catalog as F26 messages (`errors.<CODE>`), plus the HTTP status of each code.
// Every domain code of the attributes and product types modules is declared here once, so the
// slices that add behaviour (F06.2 onwards) only throw `attributeError(code, ...)`.

export const ATTRIBUTE_ERRORS = {
  ATTRIBUTE_NOT_IN_PRODUCT_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_NOT_IN_PRODUCT_TYPE',
      source: 'This attribute is not assigned to the product type.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_NOT_IN_PRODUCT_TYPE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_NOT_IN_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_NOT_IN_TYPE',
      source: 'This attribute is not assigned to the page type.',
      description:
        'Message of the attributes error code ATTRIBUTE_NOT_IN_TYPE, shown to developers and in the dashboard when the values of a page name an attribute its page type does not have.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_TYPE_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_TYPE_MISMATCH',
      source: 'This attribute belongs to a different kind of type.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_TYPE_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_ALREADY_ASSIGNED: {
    status: 409,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_ALREADY_ASSIGNED',
      source: 'This attribute is already assigned to the product type.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_ALREADY_ASSIGNED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_VALUE_INVALID: {
    status: 422,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_VALUE_INVALID',
      source: 'The value is not valid for this attribute.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_VALUE_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_NOT_IN_ATTRIBUTE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_NOT_IN_ATTRIBUTE',
      source: 'The value belongs to a different attribute.',
      description:
        'Message of the attributes and product types error code VALUE_NOT_IN_ATTRIBUTE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_ARCHIVED: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_ARCHIVED',
      source: 'This value is archived and cannot be newly assigned.',
      description:
        'Message of the attributes and product types error code VALUE_ARCHIVED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INLINE_VALUE_CREATION_DISABLED: {
    status: 422,
    message: defineMessage({
      key: 'errors.INLINE_VALUE_CREATION_DISABLED',
      source: 'New values cannot be created from here for this attribute.',
      description:
        'Message of the attributes and product types error code INLINE_VALUE_CREATION_DISABLED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_MANY_VALUES: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_MANY_VALUES',
      source: 'Too many values were given.',
      description:
        'Message of the attributes and product types error code TOO_MANY_VALUES, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  TOO_FEW_VALUES: {
    status: 422,
    message: defineMessage({
      key: 'errors.TOO_FEW_VALUES',
      source: 'Too few values were given.',
      description:
        'Message of the attributes and product types error code TOO_FEW_VALUES, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_TOO_SHORT: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_TOO_SHORT',
      source: 'The value is too short.',
      description:
        'Message of the attributes and product types error code VALUE_TOO_SHORT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_TOO_LONG: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_TOO_LONG',
      source: 'The value is too long.',
      description:
        'Message of the attributes and product types error code VALUE_TOO_LONG, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_PATTERN_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_PATTERN_MISMATCH',
      source: 'The value does not match the required pattern.',
      description:
        'Message of the attributes and product types error code VALUE_PATTERN_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_OUT_OF_RANGE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_OUT_OF_RANGE',
      source: 'The value is outside the allowed range.',
      description:
        'Message of the attributes and product types error code VALUE_OUT_OF_RANGE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_TOO_PRECISE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_TOO_PRECISE',
      source: 'The value has more decimal places than allowed.',
      description:
        'Message of the attributes and product types error code VALUE_TOO_PRECISE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_STEP_MISMATCH: {
    status: 422,
    message: defineMessage({
      key: 'errors.VALUE_STEP_MISMATCH',
      source: 'The value is not a multiple of the allowed step.',
      description:
        'Message of the attributes and product types error code VALUE_STEP_MISMATCH, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  UNIT_INCOMPATIBLE: {
    status: 422,
    message: defineMessage({
      key: 'errors.UNIT_INCOMPATIBLE',
      source: 'The unit does not match the unit system of this attribute.',
      description:
        'Message of the attributes and product types error code UNIT_INCOMPATIBLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  FILE_TYPE_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.FILE_TYPE_NOT_ALLOWED',
      source: 'This file type is not allowed for this attribute.',
      description:
        'Message of the attributes and product types error code FILE_TYPE_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  FILE_TOO_LARGE: {
    status: 422,
    message: defineMessage({
      key: 'errors.FILE_TOO_LARGE',
      source: 'The file is larger than this attribute allows.',
      description:
        'Message of the attributes and product types error code FILE_TOO_LARGE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ASSET_NOT_READY: {
    status: 422,
    message: defineMessage({
      key: 'errors.ASSET_NOT_READY',
      source: 'The file is still being processed.',
      description:
        'Message of the attributes and product types error code ASSET_NOT_READY, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  FILE_NOT_PUBLIC: {
    status: 422,
    message: defineMessage({
      key: 'errors.FILE_NOT_PUBLIC',
      source: 'A file shown in the storefront must be public.',
      description:
        'Message of the attributes and product types error code FILE_NOT_PUBLIC, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERENCE_TARGET_NOT_FOUND: {
    status: 422,
    message: defineMessage({
      key: 'errors.REFERENCE_TARGET_NOT_FOUND',
      source: 'The referenced item does not exist.',
      description:
        'Message of the attributes and product types error code REFERENCE_TARGET_NOT_FOUND, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REFERENCE_TARGET_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.REFERENCE_TARGET_NOT_ALLOWED',
      source: 'The referenced item is not of an allowed type.',
      description:
        'Message of the attributes and product types error code REFERENCE_TARGET_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SELF_REFERENCE: {
    status: 422,
    message: defineMessage({
      key: 'errors.SELF_REFERENCE',
      source: 'An item cannot reference itself.',
      description:
        'Message of the attributes and product types error code SELF_REFERENCE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  URL_SCHEME_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.URL_SCHEME_NOT_ALLOWED',
      source: 'The URL scheme is not allowed.',
      description:
        'Message of the attributes and product types error code URL_SCHEME_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  URL_DOMAIN_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.URL_DOMAIN_NOT_ALLOWED',
      source: 'The URL domain is not allowed.',
      description:
        'Message of the attributes and product types error code URL_DOMAIN_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  EMAIL_DOMAIN_NOT_ALLOWED: {
    status: 422,
    message: defineMessage({
      key: 'errors.EMAIL_DOMAIN_NOT_ALLOWED',
      source: 'The email domain is not allowed.',
      description:
        'Message of the attributes and product types error code EMAIL_DOMAIN_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_VALUE_NOT_UNIQUE: {
    status: 409,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_VALUE_NOT_UNIQUE',
      source: 'Another item already has this value.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_VALUE_NOT_UNIQUE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VARIANT_SELECTION_INCOMPLETE: {
    status: 422,
    message: defineMessage({
      key: 'errors.VARIANT_SELECTION_INCOMPLETE',
      source: 'The variant is missing a value for a selection attribute.',
      description:
        'Message of the attributes and product types error code VARIANT_SELECTION_INCOMPLETE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  DUPLICATE_VARIANT_COMBINATION: {
    status: 409,
    message: defineMessage({
      key: 'errors.DUPLICATE_VARIANT_COMBINATION',
      source: 'Another variant of this product has the same combination.',
      description:
        'Message of the attributes and product types error code DUPLICATE_VARIANT_COMBINATION, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  REQUIRED_ATTRIBUTES_MISSING: {
    status: 422,
    message: defineMessage({
      key: 'errors.REQUIRED_ATTRIBUTES_MISSING',
      source: 'Required attributes have no value.',
      description:
        'Message of the attributes and product types error code REQUIRED_ATTRIBUTES_MISSING, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SLUG_LOCKED: {
    status: 409,
    message: defineMessage({
      key: 'errors.SLUG_LOCKED',
      source: 'The slug can no longer be changed this way because the attribute is in use.',
      description:
        'Message of the attributes and product types error code SLUG_LOCKED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INPUT_TYPE_IMMUTABLE: {
    status: 409,
    message: defineMessage({
      key: 'errors.INPUT_TYPE_IMMUTABLE',
      source: 'The input type of an attribute cannot be changed.',
      description:
        'Message of the attributes and product types error code INPUT_TYPE_IMMUTABLE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  INPUT_TYPE_CONVERSION_NOT_ALLOWED: {
    status: 409,
    message: defineMessage({
      key: 'errors.INPUT_TYPE_CONVERSION_NOT_ALLOWED',
      source: 'This input type cannot be converted to the requested one.',
      description:
        'Message of the attributes and product types error code INPUT_TYPE_CONVERSION_NOT_ALLOWED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  CONVERSION_DATA_LOSS: {
    status: 409,
    message: defineMessage({
      key: 'errors.CONVERSION_DATA_LOSS',
      source: 'The conversion would lose existing values.',
      description:
        'Message of the attributes and product types error code CONVERSION_DATA_LOSS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOT_FILTERABLE_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOT_FILTERABLE_TYPE',
      source: 'This kind of attribute cannot be used as a storefront filter.',
      description:
        'Message of the attributes and product types error code NOT_FILTERABLE_TYPE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  NOT_APPLICABLE_FOR_ATTRIBUTE_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.NOT_APPLICABLE_FOR_ATTRIBUTE_TYPE',
      source: 'This setting does not apply to this attribute type.',
      description:
        'Message of the attributes and product types error code NOT_APPLICABLE_FOR_ATTRIBUTE_TYPE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  KEY_SPEC_LIMIT_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.KEY_SPEC_LIMIT_EXCEEDED',
      source: 'A product type can have at most six key specifications.',
      description:
        'Message of the attributes and product types error code KEY_SPEC_LIMIT_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SELECTION_LIMIT_EXCEEDED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SELECTION_LIMIT_EXCEEDED',
      source: 'A product type can have at most five selection attributes.',
      description:
        'Message of the attributes and product types error code SELECTION_LIMIT_EXCEEDED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE: {
    status: 422,
    message: defineMessage({
      key: 'errors.SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE',
      source: 'This kind of attribute cannot be a variant selection.',
      description:
        'Message of the attributes and product types error code SELECTION_NOT_SUPPORTED_FOR_INPUT_TYPE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SELECTION_REQUIRES_VARIANTS: {
    status: 422,
    message: defineMessage({
      key: 'errors.SELECTION_REQUIRES_VARIANTS',
      source: 'Selection attributes need a product type with variants.',
      description:
        'Message of the attributes and product types error code SELECTION_REQUIRES_VARIANTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SELECTION_REQUIRES_DEFAULT: {
    status: 422,
    message: defineMessage({
      key: 'errors.SELECTION_REQUIRES_DEFAULT',
      source: 'A default value is needed for the existing variants.',
      description:
        'Message of the attributes and product types error code SELECTION_REQUIRES_DEFAULT, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  ATTRIBUTE_IN_USE_AS_SELECTION: {
    status: 409,
    message: defineMessage({
      key: 'errors.ATTRIBUTE_IN_USE_AS_SELECTION',
      source: 'The attribute is used to tell variants apart.',
      description:
        'Message of the attributes and product types error code ATTRIBUTE_IN_USE_AS_SELECTION, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUE_IN_USE_AS_SELECTION: {
    status: 409,
    message: defineMessage({
      key: 'errors.VALUE_IN_USE_AS_SELECTION',
      source: 'The value is used to tell variants apart.',
      description:
        'Message of the attributes and product types error code VALUE_IN_USE_AS_SELECTION, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  MERGE_WOULD_DUPLICATE_VARIANTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.MERGE_WOULD_DUPLICATE_VARIANTS',
      source: 'Merging would give two variants of a product the same combination.',
      description:
        'Message of the attributes and product types error code MERGE_WOULD_DUPLICATE_VARIANTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  VALUES_DIFFER_ACROSS_VARIANTS: {
    status: 409,
    message: defineMessage({
      key: 'errors.VALUES_DIFFER_ACROSS_VARIANTS',
      source: 'The variants of a product hold different values.',
      description:
        'Message of the attributes and product types error code VALUES_DIFFER_ACROSS_VARIANTS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  HAS_VARIANTS_CHANGE_BLOCKED: {
    status: 409,
    message: defineMessage({
      key: 'errors.HAS_VARIANTS_CHANGE_BLOCKED',
      source: 'Some products of this type have more than one variant.',
      description:
        'Message of the attributes and product types error code HAS_VARIANTS_CHANGE_BLOCKED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  KIND_LOCKED: {
    status: 409,
    message: defineMessage({
      key: 'errors.KIND_LOCKED',
      source: 'The kind of a product type cannot change while it has products.',
      description:
        'Message of the attributes and product types error code KIND_LOCKED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SWATCH_COLOR_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SWATCH_COLOR_REQUIRED',
      source: 'A swatch of this attribute needs a color.',
      description:
        'Message of the attributes and product types error code SWATCH_COLOR_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SWATCH_IMAGE_REQUIRED: {
    status: 422,
    message: defineMessage({
      key: 'errors.SWATCH_IMAGE_REQUIRED',
      source: 'A swatch of this attribute needs an image.',
      description:
        'Message of the attributes and product types error code SWATCH_IMAGE_REQUIRED, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SYSTEM_VALUE: {
    status: 422,
    message: defineMessage({
      key: 'errors.SYSTEM_VALUE',
      source: 'This value is built in and cannot be added, archived or deleted.',
      description:
        'Message of the attributes and product types error code SYSTEM_VALUE, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  SCHEMA_CHANGE_IN_PROGRESS: {
    status: 409,
    message: defineMessage({
      key: 'errors.SCHEMA_CHANGE_IN_PROGRESS',
      source: 'Another change to this schema is still running.',
      description:
        'Message of the attributes and product types error code SCHEMA_CHANGE_IN_PROGRESS, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
  IMPACT_TOKEN_INVALID: {
    status: 409,
    message: defineMessage({
      key: 'errors.IMPACT_TOKEN_INVALID',
      source: 'The confirmation has expired or the impact has changed.',
      description:
        'Message of the attributes and product types error code IMPACT_TOKEN_INVALID, shown to developers and in the dashboard when a request fails.',
      ui_element: 'message',
    }),
  },
} as const satisfies Record<string, { status: number; message: MessageDescriptor }>;

export type AttributeErrorCode = keyof typeof ATTRIBUTE_ERRORS;

/** A domain error of F06 §9.6: its own status and message key. */
export function attributeError(
  code: AttributeErrorCode,
  field?: string,
  details?: Record<string, unknown>,
  /** A message the merchant configured (`regex_message`), shown instead of the catalog text. */
  message?: string,
): ApiError {
  const entry = ATTRIBUTE_ERRORS[code];
  return new ApiError(
    {
      code,
      message: message ?? entry.message.source,
      messageKey: entry.message.key,
      ...(field === undefined ? {} : { field }),
      ...(details === undefined ? {} : { details }),
    },
    { status: entry.status },
  );
}
