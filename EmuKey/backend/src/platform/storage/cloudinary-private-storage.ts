// Triển khai lưu trữ tệp riêng tư qua Cloudinary.
import { createHash } from 'node:crypto';
import type { ReadableStream } from 'node:stream/web';

import { withDeadline } from '../lifecycle/with-deadline.js';
import type { PrivateStoragePort } from './private-storage.port.js';

interface CloudinaryOptions {
  cloudName: string;
  apiKey: string;
  apiSecret: string;
  folder: string;
  timeoutMs?: number;
  maxDownloadBytes?: number;
}

/** Dùng API có chữ ký để thao tác với tệp riêng tư trên Cloudinary. */
export class CloudinaryPrivateStorage implements PrivateStoragePort {
  constructor(private readonly options: CloudinaryOptions) {}

  /** Ghi nội dung tệp riêng tư theo khóa được cung cấp. */
  async put(key: string, content: Buffer): Promise<void> {
    const publicId = this.publicId(key);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const signature = sign({ folder: this.options.folder, public_id: publicId, timestamp, type: 'authenticated' }, this.options.apiSecret);
    const form = new FormData();
    form.append('file', new Blob([content]));
    form.append('api_key', this.options.apiKey);
    form.append('folder', this.options.folder);
    form.append('public_id', publicId);
    form.append('timestamp', timestamp);
    form.append('type', 'authenticated');
    form.append('signature', signature);
    await this.request('upload', { method: 'POST', body: form }, (response) => {
      if (!response.ok) throw new Error(`CLOUDINARY_UPLOAD_${response.status}`);
    });
  }

  /** Đọc nội dung theo khóa và trả null khi tệp không tồn tại. */
  async get(key: string): Promise<Buffer | null> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const publicId = this.cloudinaryPublicId(key);
    const signature = sign({ public_id: publicId, timestamp, type: 'authenticated' }, this.options.apiSecret);
    return this.request('download', {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ api_key: this.options.apiKey, public_id: publicId, timestamp, type: 'authenticated', signature }),
    }, (response) => {
      if (response.status === 404) return null;
      if (!response.ok) throw new Error(`CLOUDINARY_DOWNLOAD_${response.status}`);
      return this.readDownload(response);
    });
  }

  /** Xóa nội dung riêng tư tương ứng với khóa. */
  async delete(key: string): Promise<void> {
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const publicId = this.cloudinaryPublicId(key);
    const signature = sign({ public_id: publicId, timestamp, type: 'authenticated' }, this.options.apiSecret);
    const form = new URLSearchParams({ api_key: this.options.apiKey, public_id: publicId, timestamp, type: 'authenticated', signature });
    await this.request('destroy', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: form,
    }, (response) => {
      if (!response.ok) throw new Error(`CLOUDINARY_DELETE_${response.status}`);
    });
  }

  private publicId(key: string): string {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,240}$/u.test(key)) throw new Error('INVALID_STORAGE_KEY');
    return key;
  }

  private cloudinaryPublicId(key: string): string {
    const publicId = this.publicId(key);
    return `${this.options.folder.replace(/\/+$/u, '')}/${publicId}`;
  }

  private async readDownload(response: Response): Promise<Buffer> {
    const maxBytes = this.options.maxDownloadBytes ?? 10_485_760;
    if (Number(response.headers.get('content-length')) > maxBytes) {
      throw new Error('CLOUDINARY_DOWNLOAD_TOO_LARGE');
    }
    // Fetch response bodies are byte streams. Undici leaves the chunk type unspecified.
    const body = response.body as ReadableStream<Uint8Array> | null;
    const reader = body?.getReader();
    if (!reader) return Buffer.alloc(0);

    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return Buffer.concat(chunks, bytes);
        bytes += value.byteLength;
        if (bytes > maxBytes) throw new Error('CLOUDINARY_DOWNLOAD_TOO_LARGE');
        chunks.push(value);
      }
    } catch (error) {
      await reader.cancel().catch(() => undefined);
      throw error;
    } finally {
      reader.releaseLock();
    }
  }

  private request<T>(
    action: 'upload' | 'download' | 'destroy',
    init: RequestInit,
    handle: (response: Response) => T | Promise<T>,
  ): Promise<T> {
    const url = `https://api.cloudinary.com/v1_1/${encodeURIComponent(this.options.cloudName)}/raw/${action}`;
    return withDeadline(async (signal) => {
      const response = await fetch(url, { ...init, signal });
      try {
        return await handle(response);
      } finally {
        if (!response.bodyUsed) await response.body?.cancel().catch(() => undefined);
      }
    }, this.options.timeoutMs ?? 15_000, 'CLOUDINARY_TIMEOUT');
  }
}

/** Tạo chữ ký Cloudinary từ các tham số upload hoặc xóa và secret của API. */
function sign(params: Record<string, string | number>, secret: string): string {
  const canonical = Object.entries(params).filter(([, value]) => value !== '').sort(([left], [right]) => left.localeCompare(right)).map(([key, value]) => `${key}=${value}`).join('&');
  return createHash('sha1').update(`${canonical}${secret}`).digest('hex');
}
