// Triển khai lưu trữ tệp riêng tư trên hệ thống tệp cục bộ.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve, sep } from 'node:path';

import type { PrivateStoragePort } from './private-storage.port.js';

/** Ánh xạ khóa lưu trữ sang tệp bên dưới thư mục cục bộ. */
export class LocalPrivateStorage implements PrivateStoragePort {
  private readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** Xóa nội dung riêng tư tương ứng với khóa. */
  async delete(key: string): Promise<void> {
    await rm(this.path(key), { force: true });
  }

  /** Đọc nội dung theo khóa và trả null khi tệp không tồn tại. */
  async get(key: string): Promise<Buffer | null> {
    try {
      return await readFile(this.path(key));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
  }

  /** Ghi nội dung tệp riêng tư theo khóa được cung cấp. */
  async put(key: string, content: Buffer): Promise<void> {
    const path = this.path(key);
    await mkdir(dirname(path), { recursive: true });
    // Dùng chế độ tạo mới độc quyền để tránh ghi đè và chỉ cấp quyền đọc ghi cho chủ tệp.
    await writeFile(path, content, { flag: 'wx', mode: 0o600 });
  }

  private path(key: string): string {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9/_-]{0,240}$/.test(key))
      throw new Error('INVALID_STORAGE_KEY');
    const path = resolve(this.root, key);
    // Kiểm tra lại đường dẫn đã chuẩn hóa để thao tác chỉ diễn ra trong thư mục lưu trữ.
    if (!path.startsWith(`${this.root}${sep}`))
      throw new Error('INVALID_STORAGE_KEY');
    return path;
  }
}
