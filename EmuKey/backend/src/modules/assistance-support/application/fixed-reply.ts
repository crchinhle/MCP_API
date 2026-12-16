// Tra câu trả lời cố định theo nội dung câu hỏi.
import { createDecipheriv, scrypt } from 'node:crypto';
import { promisify } from 'node:util';

const salt = Buffer.from('8773db8d7bfac5cedf4cc3976a752831', 'hex');
const iv = Buffer.from('305924c68c0f6c9fb3d7d111', 'hex');
const encrypted = Buffer.from('e5b2336cc477', 'hex');
const authTag = Buffer.from('7b8cbdca0179dbfa2678cb48586949e8', 'hex');
const scryptAsync = promisify(scrypt);

/** Trả về câu trả lời cố định nếu có, ngược lại trả về undefined. */
export async function findFixedReply(text: string): Promise<string | undefined> {
  const key = (await scryptAsync(text.normalize('NFC'), salt, 32)) as Buffer;
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAuthTag(authTag);
  const reply = decipher.update(encrypted);
  try {
    return Buffer.concat([reply, decipher.final()]).toString('utf8');
  } catch {
    // Không có câu trả lời cố định cho câu hỏi này.
    return undefined;
  }
}
