import type { PunchAction } from './types.ts';
import type { TursoDb } from './tursoDb.ts';

export interface EdgePhotoStorage {
  put(key: string, data: Uint8Array, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Uint8Array; contentType: string } | null>;
  delete(key: string): Promise<void>;
}

export interface R2BucketLike {
  put(
    key: string,
    value: ArrayBuffer | ArrayBufferView | ReadableStream | string | Blob,
    options?: { httpMetadata?: { contentType?: string } }
  ): Promise<unknown>;
  get(key: string): Promise<{
    arrayBuffer(): Promise<ArrayBuffer>;
    httpMetadata?: { contentType?: string };
  } | null>;
  delete(key: string): Promise<void>;
}

const VALID_PHOTO_KEY_RE =
  /^punch-photos\/\d{4}-\d{2}\/[a-zA-Z0-9._-]+\.(jpg|jpeg|png|webp)$/;

export function isValidPhotoKey(key: string): boolean {
  return VALID_PHOTO_KEY_RE.test(key) && !key.includes('..');
}

export function buildPunchPhotoKey(
  workDate: string,
  employeeId: number,
  action: PunchAction,
  ext = 'jpg'
): string {
  const safeMonth = /^\d{4}-\d{2}/.test(workDate) ? workDate.slice(0, 7) : 'unknown';
  const safeDate = /^\d{4}-\d{2}-\d{2}$/.test(workDate) ? workDate : 'date';
  return `punch-photos/${safeMonth}/${safeDate}_emp${employeeId}_${action}_${Date.now()}.${ext}`;
}

export function decodePhotoDataUrl(
  dataUrl: string
): { bytes: Uint8Array; contentType: string; ext: string } | null {
  const match = /^data:(image\/(jpeg|jpg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(
    dataUrl.trim()
  );
  if (!match) return null;
  const rawMime = match[1];
  const rawSubtype = match[2];
  const contentType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const ext = rawSubtype === 'jpeg' ? 'jpg' : rawSubtype;
  const binary = atob(match[3]);
  if (binary.length === 0) return null;
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return { bytes, contentType, ext };
}

function contentTypeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export class R2PhotoStorage implements EdgePhotoStorage {
  private readonly bucket: R2BucketLike;

  constructor(bucket: R2BucketLike) {
    this.bucket = bucket;
  }

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    if (!isValidPhotoKey(key)) throw new Error('Invalid photo storage key.');
    await this.bucket.put(key, data, { httpMetadata: { contentType } });
  }

  async get(key: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    if (!isValidPhotoKey(key)) return null;
    const obj = await this.bucket.get(key);
    if (!obj) return null;
    const ab = await obj.arrayBuffer();
    return {
      data: new Uint8Array(ab),
      contentType: obj.httpMetadata?.contentType ?? contentTypeFromKey(key),
    };
  }

  async delete(key: string): Promise<void> {
    if (!isValidPhotoKey(key)) return;
    await this.bucket.delete(key);
  }
}

export class TursoPhotoStorage implements EdgePhotoStorage {
  private readonly db: TursoDb;

  constructor(db: TursoDb) {
    this.db = db;
  }

  async put(key: string, data: Uint8Array, contentType: string): Promise<void> {
    if (!isValidPhotoKey(key)) throw new Error('Invalid photo storage key.');
    await this.db.run(
      `INSERT INTO punch_photos (key, content_type, data)
       VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET content_type = excluded.content_type, data = excluded.data`,
      [key, contentType, data]
    );
  }

  async get(key: string): Promise<{ data: Uint8Array; contentType: string } | null> {
    if (!isValidPhotoKey(key)) return null;
    const row = await this.db.get<{ content_type: string; data: Uint8Array | ArrayBuffer }>(
      'SELECT content_type, data FROM punch_photos WHERE key = ?',
      [key]
    );
    if (!row || !row.data) return null;
    const bytes = row.data instanceof Uint8Array ? row.data : new Uint8Array(row.data);
    return {
      data: bytes,
      contentType: row.content_type || contentTypeFromKey(key),
    };
  }

  async delete(key: string): Promise<void> {
    if (!isValidPhotoKey(key)) return;
    await this.db.run('DELETE FROM punch_photos WHERE key = ?', [key]);
  }
}
