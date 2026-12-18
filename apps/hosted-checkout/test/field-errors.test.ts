import { describe, expect, it } from 'vitest';
import { addressFieldErrors } from '../src/lib/field-errors';

describe('addressFieldErrors', () => {
  it('maps the F15 field errors of ADDRESS_INVALID to their form fields', () => {
    expect(
      addressFieldErrors([
        {
          code: 'ADDRESS_INVALID',
          message: 'Check the address.',
          field: 'address.phone',
          details: {
            field_errors: [
              { field: 'address.phone', reason: 'invalid_phone' },
              { field: 'address.postal_code', reason: 'invalid_postal_code' },
            ],
          },
        },
      ]),
    ).toEqual({ phone: 'invalid_phone', postal_code: 'invalid_postal_code' });
  });

  it('reads the field and reason of a single error, and the country of COUNTRY_NOT_SERVED', () => {
    expect(
      addressFieldErrors([
        {
          code: 'ADDRESS_INVALID',
          message: '',
          field: 'address.city',
          details: { reason: 'required' },
        },
        { code: 'COUNTRY_NOT_SERVED', message: '', field: 'shipping_address.country' },
      ]),
    ).toEqual({ city: 'required', country: 'unknown_country' });
  });

  it('leaves out errors that name no address field', () => {
    expect(addressFieldErrors([{ code: 'PAYMENT_FAILED', message: '' }])).toEqual({});
    expect(addressFieldErrors([{ code: 'INVALID', message: '', field: 'address.vat_id' }])).toEqual(
      {},
    );
  });
});
