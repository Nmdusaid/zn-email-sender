import type { Request } from 'express';
import { HttpError } from './http.js';

export interface UploadedFile {
  field: string;
  name: string;
  type: string;
  data: Buffer;
}

/**
 * Parses multipart/form-data using Node's built-in WHATWG Request parser (no extra dependency).
 * The body is size-limited while streaming, before anything is parsed.
 */
export async function parseMultipart(req: Request, maxBytes: number): Promise<{ fields: Record<string, string>; files: UploadedFile[] }> {
  const contentType = String(req.headers['content-type'] ?? '');
  if (!contentType.toLowerCase().startsWith('multipart/form-data')) throw new HttpError(415, 'Expected a file upload (multipart/form-data).');
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared && declared > maxBytes) throw new HttpError(413, `Upload is too large (max ${(maxBytes / 1048576).toFixed(0)} MB per request).`);

  const chunks: Buffer[] = [];
  let total = 0;
  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new HttpError(413, `Upload is too large (max ${(maxBytes / 1048576).toFixed(0)} MB per request).`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve());
    req.on('error', reject);
  });

  const webReq = new globalThis.Request('http://upload.local/', {
    method: 'POST',
    headers: { 'content-type': contentType },
    body: Buffer.concat(chunks),
  });
  let form: FormData;
  try {
    form = await webReq.formData();
  } catch {
    throw new HttpError(400, 'Could not read the uploaded files.');
  }
  const fields: Record<string, string> = {};
  const files: UploadedFile[] = [];
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value;
    else files.push({ field: key, name: value.name, type: value.type, data: Buffer.from(await value.arrayBuffer()) });
  }
  return { fields, files };
}
