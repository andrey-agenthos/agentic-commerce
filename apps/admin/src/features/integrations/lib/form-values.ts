import type { ConnectionMode } from '@commerce/contracts';
import type { FieldValues } from './schema-fields';

/** One shape for every connection form: the dynamic fields live under `fields`. */
export type ConnectionFormValues = {
  name: string;
  mode: ConnectionMode;
  fields: FieldValues;
  certificate: { format: 'pem' | 'pkcs12'; data_base64: string; passphrase: string };
};

export const EMPTY_CERTIFICATE: ConnectionFormValues['certificate'] = {
  format: 'pem',
  data_base64: '',
  passphrase: '',
};

/** The contract's `certificate` input, or undefined while no file is chosen. */
export function certificatePayload(certificate: ConnectionFormValues['certificate']) {
  if (certificate.data_base64 === '') return undefined;
  return {
    format: certificate.format,
    data_base64: certificate.data_base64,
    ...(certificate.passphrase === '' ? {} : { passphrase: certificate.passphrase }),
  };
}

/** Base64 of the file bytes, in chunks so a large PKCS#12 file does not overflow the call stack. */
export async function fileToBase64(file: File): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}
