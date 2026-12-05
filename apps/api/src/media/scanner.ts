import { createConnection } from 'node:net';
import type { MalwareScanner } from './ports.js';

/** The standard anti-malware test file (EICAR); every engine reports it. */
export const EICAR = 'X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*';

/**
 * The default engine until `clamd` is configured: it only recognizes the EICAR test file. It
 * stands in for ClamAV in tests and in development; production sets `CLAMD_HOST`.
 */
export class EicarScanner implements MalwareScanner {
  scan(body: Uint8Array): Promise<{ clean: true } | { clean: false; signature: string }> {
    const found = Buffer.from(body.subarray(0, 4096)).toString('latin1').includes(EICAR);
    return Promise.resolve(
      found ? { clean: false, signature: 'Eicar-Test-Signature' } : { clean: true },
    );
  }
}

/** ClamAV over its TCP `INSTREAM` protocol (04 §9, F09 §8.2): no client library needed. */
export class ClamdScanner implements MalwareScanner {
  constructor(private readonly options: { host: string; port: number; timeoutMs?: number }) {}

  scan(body: Uint8Array): Promise<{ clean: true } | { clean: false; signature: string }> {
    return new Promise((resolve, reject) => {
      const socket = createConnection({ host: this.options.host, port: this.options.port });
      socket.setTimeout(this.options.timeoutMs ?? 60_000);
      let answer = '';
      socket.on('data', (chunk: Buffer) => {
        answer += chunk.toString('utf8');
      });
      socket.on('timeout', () => {
        socket.destroy(new Error('clamd timed out'));
      });
      socket.on('error', reject);
      socket.on('close', () => {
        const text = answer.replace(/\0/g, '').trim();
        const found = /^stream:\s*(.+)\s+FOUND$/.exec(text);
        if (found?.[1]) resolve({ clean: false, signature: found[1] });
        else if (/^stream:\s*OK$/.test(text)) resolve({ clean: true });
        else reject(new Error(`clamd: ${text === '' ? 'no answer' : text}`));
      });
      socket.on('connect', () => {
        socket.write('zINSTREAM\0');
        const chunkSize = 64 * 1024;
        for (let offset = 0; offset < body.byteLength; offset += chunkSize) {
          const part = body.subarray(offset, Math.min(offset + chunkSize, body.byteLength));
          const length = Buffer.alloc(4);
          length.writeUInt32BE(part.byteLength);
          socket.write(length);
          socket.write(part);
        }
        socket.write(Buffer.alloc(4));
      });
    });
  }
}
