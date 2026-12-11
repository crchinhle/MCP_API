// Khai báo giao diện lưu trữ riêng tư và token tiêm phụ thuộc.
export const PRIVATE_STORAGE = Symbol('PRIVATE_STORAGE');

/** Quy định các thao tác mà adapter lưu trữ riêng tư phải cung cấp. */
export interface PrivateStoragePort {
  delete(key: string): Promise<void>;
  get(key: string): Promise<Buffer | null>;
  put(key: string, content: Buffer, contentType?: string): Promise<void>;
}
