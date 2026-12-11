// Rút trích mã lỗi có cấu trúc để ghi chẩn đoán backend.
const MACHINE_CODE = /^[A-Z][A-Z0-9_]{2,79}$/;
const HISTORICAL_NONCE_MISSING = 'column "verified_historical_nonce" does not exist';
const POSTGRES_IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/;
const POSTGRES_PROJECT_CODE = /^(?:CHAIN|CHAIN_EVENT|LICENSE|ACTIVATION)_[A-Z][A-Z0-9_]{1,70}$/;
const PROJECTION_RAISES = new Map([
  ['License expiry changes only once with exact renewal apply or rollback', 'LICENSE_EXPIRY_RENEWAL_EVIDENCE_REQUIRED'],
  ['Current activation key changes only by exact confirmed pending ROTATE promotion', 'LICENSE_KEY_PROMOTION_EVIDENCE_REQUIRED'],
  ['Pending ROTATE pointer changes only after confirmation or definitive resolution', 'LICENSE_PENDING_ROTATION_EVIDENCE_REQUIRED'],
  ['Initial key trust requires exact confirmed LICENSE_ISSUED evidence', 'LICENSE_INITIAL_KEY_TRUST_EVIDENCE_REQUIRED'],
  ['Restored key trust requires exact canonical key event', 'LICENSE_RESTORED_KEY_TRUST_EVIDENCE_REQUIRED'],
  ['PENDING_ONCHAIN License cannot retain a confirmed canonical event', 'LICENSE_PENDING_HAS_CANONICAL_EVENT'],
  ['License projection must point to its latest confirmed canonical event', 'LICENSE_CANONICAL_PROJECTION_MISMATCH'],
]);
const KEY_TRUST_TRANSITION = /^Invalid activation key trust transition: (?:PENDING_FINALITY|TRUSTED|UNTRUSTED_REORG) -> (?:PENDING_FINALITY|TRUSTED|UNTRUSTED_REORG)$/;

/** Đọc mã PostgreSQL từ lỗi có cấu trúc. */
export function postgresErrorCode(error: unknown): string | undefined {
  if (!(error instanceof Error) || !('code' in error)) return undefined;
  return typeof error.code === 'string' && /^[0-9A-Z]{5}$/.test(error.code) ? error.code : undefined;
}

/** Nhận diện lỗi thiếu cột nonce lịch sử để chẩn đoán schema. */
export function historicalNonceSchemaMissing(error: unknown): boolean {
  return error instanceof Error && postgresErrorCode(error) === '42703' &&
    error.message === HISTORICAL_NONCE_MISSING;
}

/** Rút trích các trường chẩn đoán từ lỗi backend. */
export function errorDiagnostics(error: unknown) {
  if (!(error instanceof Error)) return {};
  const cause = error.cause instanceof Error ? error.cause : error;
  const sqlState = postgresErrorCode(cause);
  const failureCode = sqlState === 'P0001'
    ? PROJECTION_RAISES.get(cause.message) ??
      (KEY_TRUST_TRANSITION.test(cause.message) ? 'LICENSE_KEY_TRUST_TRANSITION_INVALID' :
        POSTGRES_PROJECT_CODE.test(cause.message) ? cause.message : undefined)
    : MACHINE_CODE.test(cause.message) ? cause.message : undefined;
  const identifiers: Partial<Record<'constraint' | 'table' | 'column', string>> = {};
  if (sqlState) {
    for (const field of ['constraint', 'table', 'column'] as const) {
      const value: unknown = Reflect.get(cause, field);
      if (typeof value === 'string' && POSTGRES_IDENTIFIER.test(value)) identifiers[field] = value;
    }
  }
  const message = historicalNonceSchemaMissing(cause) ? HISTORICAL_NONCE_MISSING
    : failureCode ?? (error !== cause && MACHINE_CODE.test(error.message) ? error.message : undefined)
      ?? (sqlState ? `PostgreSQL error (${sqlState})` : 'Error message redacted');
  // V8 appends stack frames after the message. Keep only frames with a source
  // location and omit driver detail, request URLs, and arbitrary error text.
  const frames = (cause.stack ?? '').split('\n').filter((line) =>
    /^\s+at (?:async )?(?:[\w.$<>[\] ]+ \()?(?:file:\/\/\/|node:|\/|[A-Za-z]:[\\/])[^?@\s()]+:\d+:\d+\)?$/.test(line),
  ).slice(0, 15);
  return {
    ...(sqlState ? { sqlState } : {}),
    ...identifiers,
    ...(failureCode ? { failureCode } : {}),
    ...(error !== cause ? { cause: failureCode ?? (sqlState ? `PostgreSQL error (${sqlState})` : 'Error message redacted') } : {}),
    errorMessage: message,
    errorStack: ['Error: ' + message, ...frames].join('\n'),
  };
}
