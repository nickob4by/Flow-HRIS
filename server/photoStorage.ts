import fs from 'node:fs/promises';
import path from 'node:path';
import type { PunchAction } from './types.ts';

/**
 * Storage abstraction for attendance proof photos.
 * Local dev uses LocalDiskPhotoStorage (hris/data/punch-photos/...).
 * When deploying to Cloudflare Workers, swap in an R2PhotoStorage implementation
 * backed by an R2Bucket binding with the exact same interface.
 */
export interface PhotoStorage {
  put(key: string, data: Buffer, contentType: string): Promise<void>;
  get(key: string): Promise<{ data: Buffer; contentType: string } | null>;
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
  const stamp = Date.now();
  return `punch-photos/${safeMonth}/${safeDate}_emp${employeeId}_${action}_${stamp}.${ext}`;
}

export function decodePhotoDataUrl(
  dataUrl: string
): { buffer: Buffer; contentType: string; ext: string } | null {
  const match = /^data:(image\/(jpeg|jpg|png|webp));base64,([A-Za-z0-9+/]+=*)$/.exec(
    dataUrl.trim()
  );
  if (!match) return null;
  const rawMime = match[1];
  const rawSubtype = match[2];
  const contentType = rawMime === 'image/jpg' ? 'image/jpeg' : rawMime;
  const ext = rawSubtype === 'jpeg' ? 'jpg' : rawSubtype;
  const buffer = Buffer.from(match[3], 'base64');
  if (buffer.length === 0) return null;
  return { buffer, contentType, ext };
}

function contentTypeFromKey(key: string): string {
  const lower = key.toLowerCase();
  if (lower.endsWith('.png')) return 'image/png';
  if (lower.endsWith('.webp')) return 'image/webp';
  return 'image/jpeg';
}

export class LocalDiskPhotoStorage implements PhotoStorage {
  private readonly baseDir: string;

  constructor(baseDir: string) {
    this.baseDir = path.resolve(baseDir);
  }

  private resolveSafePath(key: string): string {
    if (!isValidPhotoKey(key)) {
      throw new Error('Invalid photo storage key.');
    }
    const resolved = path.resolve(this.baseDir, key);
    if (!resolved.startsWith(this.baseDir + path.sep)) {
      throw new Error('Photo path escapes storage root.');
    }
    return resolved;
  }

  async put(key: string, data: Buffer, _contentType: string): Promise<void> {
    const filePath = this.resolveSafePath(key);
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    await fs.writeFile(filePath, data);
  }

  async get(key: string): Promise<{ data: Buffer; contentType: string } | null> {
    if (!isValidPhotoKey(key)) return null;
    const filePath = this.resolveSafePath(key);
    try {
      const data = await fs.readFile(filePath);
      return { data, contentType: contentTypeFromKey(key) };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async delete(key: string): Promise<void> {
    if (!isValidPhotoKey(key)) return;
    const filePath = this.resolveSafePath(key);
    try {
      await fs.unlink(filePath);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw err;
      }
    }
  }
}
