import { AppError, type ServiceCredentialSummary, type ServiceCredentialsInput } from '@luypage/contracts';

const ENVELOPE_PREFIX = 'v1';
const TEXT_ENVELOPE_PREFIX = 'enc:v1';

const FORBIDDEN_MASTER_KEY_PATTERNS = [
  /^replace_with_/i,
  /^changeme/i,
  /^example/i,
  /^placeholder/i,
  /^password/i,
  /^secret/i,
  /^your[_-]/i,
];

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function fromBase64(b64: string): Uint8Array<ArrayBuffer> {
  const normalized = b64.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function decodeHexBytes(hex: string): Uint8Array | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-fA-F]+$/.test(hex)) {
    return null;
  }
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    out[i / 2] = parseInt(hex.slice(i, i + 2), 16);
  }
  return out;
}

/**
 * Validates LUYPAGE_MASTER_KEY encoding and true decoded entropy byte length (>= 32 bytes / 256 bits).
 * Supports:
 * - `hex:<64+ hex chars>` or bare 64+ char hex (`openssl rand -hex 32`) -> rejects 32-char (16-byte) hex!
 * - `base64:<43+ base64 chars>` or padded base64 (`openssl rand -base64 32`) -> verifies >= 32 decoded bytes!
 * - `raw:<passphrase>` or high-entropy passphrase (>= 32 UTF-8 bytes & sufficient diversity).
 *
 * Returns the trimmed secret string so `deriveAesKey` remains 100% backwards-compatible with existing ciphertexts.
 */
export function assertStrongMasterKey(masterSecret: string, allowLocalDevKey = false): string {
  const trimmed = masterSecret.trim();
  if (!trimmed) {
    throw new AppError(
      'MASTER_KEY_WEAK',
      '服务端 LUYPAGE_MASTER_KEY 不能为空（生产环境要求至少 32 字节高熵随机密钥，推荐 openssl rand -hex 32）。',
      503,
    );
  }

  if (allowLocalDevKey) {
    if (trimmed.length < 16) {
      throw new AppError('MASTER_KEY_WEAK', '本地开发主密钥长度至少需要 16 个字符。', 503);
    }
    return trimmed;
  }

  const lower = trimmed.toLowerCase();
  if (
    trimmed === 'luypage-local-dev-master-key-32b' ||
    FORBIDDEN_MASTER_KEY_PATTERNS.some(re => re.test(trimmed))
  ) {
    throw new AppError(
      'MASTER_KEY_PLACEHOLDER',
      '检测到示例占位符或默认开发 LUYPAGE_MASTER_KEY，请更换为 32 字节随机密钥（openssl rand -hex 32）。',
      503,
    );
  }

  if (lower.startsWith('hex:')) {
    const body = trimmed.slice(4).trim();
    const bytes = decodeHexBytes(body);
    if (!bytes || bytes.byteLength < 32) {
      throw new AppError(
        'MASTER_KEY_WEAK',
        'hex: 格式 LUYPAGE_MASTER_KEY 解码后不足 32 字节（至少需要 64 个十六进制字符）。',
        503,
      );
    }
    if (new Set(bytes).size < 6) {
      throw new AppError('MASTER_KEY_PLACEHOLDER', 'LUYPAGE_MASTER_KEY 字节熵过低，请使用随机生成密钥。', 503);
    }
    return trimmed;
  }

  if (lower.startsWith('base64:')) {
    const body = trimmed.slice(7).trim();
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(body);
    } catch {
      throw new AppError('MASTER_KEY_WEAK', 'base64: 格式 LUYPAGE_MASTER_KEY 编码无效。', 503);
    }
    if (bytes.byteLength < 32) {
      throw new AppError(
        'MASTER_KEY_WEAK',
        `base64: 格式 LUYPAGE_MASTER_KEY 解码后仅 ${bytes.byteLength} 字节，生产环境要求至少 32 字节。`,
        503,
      );
    }
    if (new Set(bytes).size < 6) {
      throw new AppError('MASTER_KEY_PLACEHOLDER', 'LUYPAGE_MASTER_KEY 字节熵过低，请使用随机生成密钥。', 503);
    }
    return trimmed;
  }

  const rawBody = lower.startsWith('raw:') ? trimmed.slice(4) : trimmed;

  // Bare hexadecimal string (e.g. from `openssl rand -hex 16` vs `openssl rand -hex 32`)
  if (/^[0-9a-fA-F]+$/.test(rawBody)) {
    const bytes = decodeHexBytes(rawBody);
    if (!bytes || bytes.byteLength < 32) {
      throw new AppError(
        'MASTER_KEY_WEAK',
        `十六进制 LUYPAGE_MASTER_KEY 解码后不足 32 字节（当前 ${rawBody.length} 个十六进制字符仅对应 ${Math.floor(rawBody.length / 2)} 字节；请使用 openssl rand -hex 32 生成 64 位十六进制密钥）。`,
        503,
      );
    }
    if (new Set(bytes).size < 6) {
      throw new AppError('MASTER_KEY_PLACEHOLDER', 'LUYPAGE_MASTER_KEY 字节熵过低，请使用随机生成密钥。', 503);
    }
    return trimmed;
  }

  // Bare padded Base64 string (e.g. from `openssl rand -base64 32`)
  if (!lower.startsWith('raw:') && /^[A-Za-z0-9+/_-]+={1,2}$/.test(rawBody)) {
    let bytes: Uint8Array;
    try {
      bytes = fromBase64(rawBody);
    } catch {
      throw new AppError('MASTER_KEY_WEAK', 'Base64 格式 LUYPAGE_MASTER_KEY 解码失败。', 503);
    }
    if (bytes.byteLength < 32) {
      throw new AppError(
        'MASTER_KEY_WEAK',
        `Base64 格式 LUYPAGE_MASTER_KEY 解码后仅 ${bytes.byteLength} 字节，生产环境要求至少 32 字节。`,
        503,
      );
    }
    if (new Set(bytes).size < 6) {
      throw new AppError('MASTER_KEY_PLACEHOLDER', 'LUYPAGE_MASTER_KEY 字节熵过低，请使用随机生成密钥。', 503);
    }
    return trimmed;
  }

  // Unpadded base64url / alphanumeric token (6 bits max per character -> need >= 43 chars for 256 bits)
  if (!lower.startsWith('raw:') && /^[A-Za-z0-9+/_-]+$/.test(rawBody)) {
    const maxDecodedBytes = Math.floor((rawBody.length * 6) / 8);
    if (maxDecodedBytes < 32) {
      throw new AppError(
        'MASTER_KEY_WEAK',
        '字母数字/Base64url 格式 LUYPAGE_MASTER_KEY 有效熵不足 32 字节（至少需要 43 个随机 Base64url 字符或 64 个十六进制字符）。',
        503,
      );
    }
    if (new Set(rawBody).size < 10) {
      throw new AppError('MASTER_KEY_PLACEHOLDER', 'LUYPAGE_MASTER_KEY 字符熵过低，请更换为高熵随机密钥。', 503);
    }
    return trimmed;
  }

  // Raw passphrase with mixed punctuation/symbols
  const utf8Bytes = new TextEncoder().encode(rawBody);
  if (utf8Bytes.byteLength < 32 || new Set(rawBody).size < 10) {
    throw new AppError(
      'MASTER_KEY_WEAK',
      '服务端 LUYPAGE_MASTER_KEY 长度或信息熵不足（生产环境要求至少 32 字节高熵随机密钥，推荐 openssl rand -hex 32）。',
      503,
    );
  }
  return trimmed;
}

async function deriveAesKey(masterSecret: string): Promise<CryptoKey> {
  const trimmed = assertStrongMasterKey(masterSecret, true);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new TextEncoder().encode(`luypage-vault-v1:${trimmed}`),
  );
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function summarizeCredentials(
  creds: ServiceCredentialsInput | null | undefined,
): ServiceCredentialSummary {
  return {
    bearerToken: Boolean(creds?.bearerToken?.trim()),
    customHeader: Boolean(creds?.headerName?.trim() && creds?.headerValue?.trim()),
    clientCert: Boolean(creds?.clientCertPem?.trim() && creds?.clientKeyPem?.trim()),
    caCert: Boolean(creds?.caCertPem?.trim()),
  };
}

export function hasAnyCredential(creds: ServiceCredentialsInput | null | undefined): boolean {
  if (!creds) return false;
  return Boolean(
    creds.bearerToken?.trim() ||
      (creds.headerName?.trim() && creds.headerValue?.trim()) ||
      creds.clientCertPem?.trim() ||
      creds.clientKeyPem?.trim() ||
      creds.caCertPem?.trim(),
  );
}

export async function encryptCredentials(
  creds: ServiceCredentialsInput,
  masterSecret: string,
): Promise<string> {
  const key = await deriveAesKey(masterSecret);
  const ivBuffer = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);
  const plaintext = new TextEncoder().encode(JSON.stringify(creds));
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, plaintext);
  return `${ENVELOPE_PREFIX}:${toBase64(iv)}:${toBase64(new Uint8Array(encrypted))}`;
}

async function decryptRawWithKey(
  ivB64: string,
  cipherB64: string,
  secret: string,
): Promise<Uint8Array> {
  const key = await deriveAesKey(secret);
  const iv = fromBase64(ivB64);
  const ciphertext = fromBase64(cipherB64);
  const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
  return new Uint8Array(decrypted);
}

export async function canDecryptCredentialsWithKey(
  envelope: string,
  masterSecret: string,
): Promise<boolean> {
  const parts = envelope.split(':');
  if (parts.length !== 3 || parts[0] !== ENVELOPE_PREFIX || !parts[1] || !parts[2]) {
    return false;
  }
  try {
    const plain = await decryptRawWithKey(parts[1], parts[2], masterSecret);
    JSON.parse(new TextDecoder().decode(plain));
    return true;
  } catch {
    return false;
  }
}

export async function decryptCredentials(
  envelope: string,
  masterSecret: string,
  previousMasterSecret?: string,
): Promise<ServiceCredentialsInput> {
  const parts = envelope.split(':');
  if (parts.length !== 3 || parts[0] !== ENVELOPE_PREFIX || !parts[1] || !parts[2]) {
    throw new AppError('VAULT_CORRUPTED', '已保存的服务凭据格式无效，请重新填写凭据。', 500);
  }
  try {
    const plain = await decryptRawWithKey(parts[1], parts[2], masterSecret);
    return JSON.parse(new TextDecoder().decode(plain)) as ServiceCredentialsInput;
  } catch {
    if (previousMasterSecret?.trim()) {
      try {
        const plain = await decryptRawWithKey(parts[1], parts[2], previousMasterSecret);
        return JSON.parse(new TextDecoder().decode(plain)) as ServiceCredentialsInput;
      } catch {
        /* fall through to unified error */
      }
    }
    throw new AppError(
      'VAULT_DECRYPT_FAILED',
      '无法解密外部服务凭据（LUYPAGE_MASTER_KEY 可能已变更），请重新配置连接凭据。',
      500,
    );
  }
}

export function isEncryptedSecretText(raw: string): boolean {
  return raw.startsWith(`${TEXT_ENVELOPE_PREFIX}:`);
}

export async function canDecryptSecretTextWithKey(
  stored: string,
  masterSecret: string,
): Promise<boolean> {
  if (!stored) return true;
  if (!isEncryptedSecretText(stored)) return false;
  const rest = stored.slice(`${TEXT_ENVELOPE_PREFIX}:`.length);
  const [ivB64, cipherB64, ...extra] = rest.split(':');
  if (!ivB64 || !cipherB64 || extra.length > 0) return false;
  try {
    await decryptRawWithKey(ivB64, cipherB64, masterSecret);
    return true;
  } catch {
    return false;
  }
}

export async function encryptSecretText(plaintext: string, masterSecret: string): Promise<string> {
  if (!plaintext) return '';
  const key = await deriveAesKey(masterSecret);
  const ivBuffer = new ArrayBuffer(12);
  const iv = new Uint8Array(ivBuffer);
  crypto.getRandomValues(iv);
  const encoded = new TextEncoder().encode(plaintext);
  const encrypted = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, encoded);
  return `${TEXT_ENVELOPE_PREFIX}:${toBase64(iv)}:${toBase64(new Uint8Array(encrypted))}`;
}

export async function decryptSecretText(
  stored: string,
  masterSecret?: string,
  previousMasterSecret?: string,
): Promise<string> {
  if (!stored) return '';
  if (!isEncryptedSecretText(stored)) {
    // Legacy plaintext row compatibility on read
    return stored;
  }
  const rest = stored.slice(`${TEXT_ENVELOPE_PREFIX}:`.length);
  const [ivB64, cipherB64, ...extra] = rest.split(':');
  if (!ivB64 || !cipherB64 || extra.length > 0 || !masterSecret?.trim()) {
    throw new AppError('VAULT_DECRYPT_FAILED', '无法解密已加密的密钥配置，请检查 LUYPAGE_MASTER_KEY。', 500);
  }
  try {
    const plain = await decryptRawWithKey(ivB64, cipherB64, masterSecret);
    return new TextDecoder().decode(plain);
  } catch {
    if (previousMasterSecret?.trim()) {
      try {
        const plain = await decryptRawWithKey(ivB64, cipherB64, previousMasterSecret);
        return new TextDecoder().decode(plain);
      } catch {
        /* fall through */
      }
    }
    throw new AppError('VAULT_DECRYPT_FAILED', '无法解密已保存的密钥配置，请重新填写密钥。', 500);
  }
}

export interface VaultPreflightCheckResult {
  checkedConnections: number;
  checkedAiSettings: number;
}

/**
 * Strictly READ-ONLY startup preflight check (P0-#20):
 * Verifies every existing ciphertext in `service_connections` and `ai_settings` can be decrypted
 * using `(masterSecret, previousMasterSecret)` BEFORE any rotation or policy scrubber runs.
 * Never modifies or deletes any row on failure, preventing accidental master-key misconfiguration
 * from destroying valid stored credentials, snapshots, or search indexes.
 */
export async function verifyVaultDecryptableReadOnly(
  db: D1Database,
  masterSecret: string,
  previousMasterSecret?: string,
  allowLocalDevKey = false,
): Promise<VaultPreflightCheckResult> {
  const validMaster = assertStrongMasterKey(masterSecret, allowLocalDevKey);
  const failedTargets: string[] = [];

  const connRows = await db
    .prepare(
      'SELECT owner_id, id, encrypted_credentials FROM service_connections WHERE encrypted_credentials IS NOT NULL',
    )
    .all<{ owner_id: string; id: string; encrypted_credentials: string }>();

  for (const row of connRows.results) {
    try {
      await decryptCredentials(row.encrypted_credentials, validMaster, previousMasterSecret);
    } catch {
      failedTargets.push(`service_connections:${row.id}`);
    }
  }

  const aiRows = await db
    .prepare("SELECT owner_id, api_key FROM ai_settings WHERE api_key != ''")
    .all<{ owner_id: string; api_key: string }>();

  for (const row of aiRows.results) {
    if (!isEncryptedSecretText(row.api_key)) continue;
    try {
      await decryptSecretText(row.api_key, validMaster, previousMasterSecret);
    } catch {
      failedTargets.push(`ai_settings:${row.owner_id}`);
    }
  }

  if (failedTargets.length > 0) {
    throw new AppError(
      'VAULT_MASTER_KEY_MISMATCH',
      `启动只读密钥预检失败：当前 LUYPAGE_MASTER_KEY（及 LUYPAGE_PREVIOUS_MASTER_KEY）无法解密既有凭据 [${failedTargets.join(', ')}]。已拒绝启动并完整保留原密文、快照与搜索索引；请恢复原主密钥，或在密钥轮换时同时配置 LUYPAGE_PREVIOUS_MASTER_KEY。`,
      503,
    );
  }

  return {
    checkedConnections: connRows.results.length,
    checkedAiSettings: aiRows.results.length,
  };
}

export interface VaultRotationReport {
  rotatedConnections: number;
  rotatedAiSettings: number;
  verifiedConnections: number;
  verifiedAiSettings: number;
  readyToDropPreviousKey: boolean;
}

/**
 * Re-encrypts all stored `service_connections.encrypted_credentials` and `ai_settings.api_key`
 * rows onto the active `masterSecret` (upgrading rows encrypted under `previousMasterSecret` or
 * legacy plaintext `ai_settings`), then performs an independent single-key verification pass
 * proving `previousMasterSecret` is no longer needed.
 */
export async function rotateVaultSecrets(
  db: D1Database,
  masterSecret: string,
  previousMasterSecret?: string,
  allowLocalDevKey = false,
): Promise<VaultRotationReport> {
  const validMaster = assertStrongMasterKey(masterSecret, allowLocalDevKey);
  const nowIso = new Date().toISOString();

  let rotatedConnections = 0;
  let rotatedAiSettings = 0;

  const connRows = await db
    .prepare(
      'SELECT owner_id, id, encrypted_credentials FROM service_connections WHERE encrypted_credentials IS NOT NULL',
    )
    .all<{ owner_id: string; id: string; encrypted_credentials: string }>();

  for (const row of connRows.results) {
    if (await canDecryptCredentialsWithKey(row.encrypted_credentials, validMaster)) {
      continue;
    }
    const plain = await decryptCredentials(
      row.encrypted_credentials,
      validMaster,
      previousMasterSecret,
    );
    const reEncrypted = await encryptCredentials(plain, validMaster);
    const res = await db
      .prepare(
        'UPDATE service_connections SET encrypted_credentials = ?, updated_at = ? WHERE owner_id = ? AND id = ? AND encrypted_credentials = ?',
      )
      .bind(reEncrypted, nowIso, row.owner_id, row.id, row.encrypted_credentials)
      .run();
    if ((res.meta?.changes ?? 0) > 0) {
      rotatedConnections++;
    }
  }

  const aiRows = await db
    .prepare("SELECT owner_id, api_key FROM ai_settings WHERE api_key != ''")
    .all<{ owner_id: string; api_key: string }>();

  for (const row of aiRows.results) {
    if (await canDecryptSecretTextWithKey(row.api_key, validMaster)) {
      continue;
    }
    const plainKey = await decryptSecretText(row.api_key, validMaster, previousMasterSecret);
    const reEncrypted = await encryptSecretText(plainKey, validMaster);
    const res = await db
      .prepare(
        'UPDATE ai_settings SET api_key = ?, updated_at = ? WHERE owner_id = ? AND api_key = ?',
      )
      .bind(reEncrypted, nowIso, row.owner_id, row.api_key)
      .run();
    if ((res.meta?.changes ?? 0) > 0) {
      rotatedAiSettings++;
    }
  }

  // Final single-key verification pass (without previousMasterSecret!)
  const verifyConns = await db
    .prepare(
      'SELECT owner_id, id, encrypted_credentials FROM service_connections WHERE encrypted_credentials IS NOT NULL',
    )
    .all<{ owner_id: string; id: string; encrypted_credentials: string }>();
  for (const row of verifyConns.results) {
    if (!(await canDecryptCredentialsWithKey(row.encrypted_credentials, validMaster))) {
      throw new AppError(
        'VAULT_ROTATION_INCOMPLETE',
        `连接器 "${row.id}" 的密钥轮换校验未通过，请暂时保留 LUYPAGE_PREVIOUS_MASTER_KEY 并重试。`,
        500,
      );
    }
  }

  const verifyAi = await db
    .prepare("SELECT owner_id, api_key FROM ai_settings WHERE api_key != ''")
    .all<{ owner_id: string; api_key: string }>();
  for (const row of verifyAi.results) {
    if (!(await canDecryptSecretTextWithKey(row.api_key, validMaster))) {
      throw new AppError(
        'VAULT_ROTATION_INCOMPLETE',
        'AI 设置的密钥轮换校验未通过，请暂时保留 LUYPAGE_PREVIOUS_MASTER_KEY 并重试。',
        500,
      );
    }
  }

  return {
    rotatedConnections,
    rotatedAiSettings,
    verifiedConnections: verifyConns.results.length,
    verifiedAiSettings: verifyAi.results.length,
    readyToDropPreviousKey: true,
  };
}

export function sanitizeUpstreamError(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[REDACTED_API_KEY]')
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret|password|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, '$1[REDACTED]@')
    .slice(0, 400);
}
