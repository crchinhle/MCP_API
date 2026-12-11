/**
 * Tầng infrastructure: lưu vết checkout intent (ý định tạo đơn chưa hoàn tất) trên AsyncStorage.
 * Giúp khôi phục đơn hàng đang chờ và tránh tạo trùng đơn khi người dùng thử lại.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';

export interface MobileCheckoutIntent {
  readonly orderId: string;
  readonly planId: string;
  readonly productId: string;
  readonly draftId?: string;
  readonly targetLicenseId?: string;
  readonly deviceQuantity?: number;
  readonly durationMonths?: number;
}

const CHECKOUT_INTENT_PREFIX = 'emukey_checkout_intent_v1_';

function storageKey(userId: string): string {
  return `${CHECKOUT_INTENT_PREFIX}${userId}`;
}

type CheckoutSelection = Pick<
  MobileCheckoutIntent, 'planId' | 'draftId' | 'targetLicenseId' | 'deviceQuantity' | 'durationMonths'
>;

// Chuỗi hóa mọi thao tác ghi/xóa AsyncStorage để tránh race condition khi đọc-sửa-ghi đồng thời.
let storageChanges = Promise.resolve();

/** Xếp hàng một tác vụ thay đổi storage chạy tuần tự sau tác vụ trước đó. */
function changeStorage(work: () => Promise<void>): Promise<void> {
  const change = storageChanges.then(work);
  storageChanges = change.catch(() => undefined);
  return change;
}

/** Đọc và chuẩn hóa danh sách checkout intent đã lưu từ AsyncStorage (tương thích ngược định dạng đơn lẻ cũ). */
async function readSavedIntents(userId: string): Promise<MobileCheckoutIntent[]> {
  const raw = await AsyncStorage.getItem(storageKey(userId));
  if (raw === null) return [];
  const parsed: unknown = JSON.parse(raw);
  // Previously the same storage entry held a single order.
  const entries: unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  return entries.map((entry) => {
    const intent = entry as Partial<MobileCheckoutIntent> | null;
    if (!intent || typeof intent.orderId !== 'string' ||
        typeof intent.planId !== 'string' || typeof intent.productId !== 'string') {
      throw new Error('Invalid saved checkout intent');
    }
    return {
      orderId: intent.orderId,
      planId: intent.planId,
      productId: intent.productId,
      ...(typeof intent.draftId === 'string' ? { draftId: intent.draftId } : {}),
      ...(typeof intent.targetLicenseId === 'string' ? { targetLicenseId: intent.targetLicenseId } : {}),
      ...(typeof intent.deviceQuantity === 'number' ? { deviceQuantity: intent.deviceQuantity } : {}),
      ...(typeof intent.durationMonths === 'number' ? { durationMonths: intent.durationMonths } : {}),
    };
  });
}

/** So khớp toàn bộ cấu hình gói mua để xác định intent có trùng với lựa chọn hiện tại hay không. */
function matchesSelection(left: CheckoutSelection, right: CheckoutSelection): boolean {
  return left.planId === right.planId && left.draftId === right.draftId &&
    left.targetLicenseId === right.targetLicenseId &&
    left.deviceQuantity === right.deviceQuantity && left.durationMonths === right.durationMonths;
}

/**
 * Tìm checkout intent đang chờ khớp với cấu hình gói mua của `userId`.
 * Chờ các thao tác ghi trước đó hoàn tất để đảm bảo đọc dữ liệu mới nhất từ AsyncStorage.
 */
export async function readCheckoutIntent(
  userId: string | null | undefined,
  selection: CheckoutSelection,
): Promise<MobileCheckoutIntent | null> {
  if (!userId) return null;
  await storageChanges;
  const entries = await readSavedIntents(userId);
  return entries.find((entry) => matchesSelection(entry, selection)) ?? null;
}

/**
 * Lưu hoặc cập nhật checkout intent vào AsyncStorage cho `userId`.
 * Loại bỏ các bản ghi trùng `orderId` hoặc trùng cấu hình mua trước khi ghi mới.
 */
export async function writeCheckoutIntent(userId: string, intent: MobileCheckoutIntent): Promise<void> {
  await changeStorage(async () => {
    const entries = await readSavedIntents(userId);
    const remaining = entries.filter((entry) => entry.orderId !== intent.orderId && !matchesSelection(entry, intent));
    await AsyncStorage.setItem(storageKey(userId), JSON.stringify([...remaining, intent]));
  });
}

/**
 * Xóa checkout intent khỏi AsyncStorage (xóa riêng một `expectedOrderId` hoặc xóa toàn bộ của `userId`).
 * Tác vụ dọn dẹp mang tính best-effort nên không ném lỗi ra ngoài nếu storage thất bại.
 */
export async function clearCheckoutIntent(
  userId: string | null | undefined,
  expectedOrderId?: string,
): Promise<void> {
  if (!userId) return;
  await changeStorage(async () => {
    if (expectedOrderId) {
      const entries = await readSavedIntents(userId);
      const remaining = entries.filter((entry) => entry.orderId !== expectedOrderId);
      if (remaining.length === entries.length) return;
      if (remaining.length) {
        await AsyncStorage.setItem(storageKey(userId), JSON.stringify(remaining));
        return;
      }
    }
    await AsyncStorage.removeItem(storageKey(userId));
  }).catch(() => undefined); // Best-effort cleanup.
}
