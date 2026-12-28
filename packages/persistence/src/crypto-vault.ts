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
  const binary = atob(b64);
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function assertStrongMasterKey(masterSecret: string, allowLocalDevKey = false): string {
  const trimmed = masterSecret.trim();
  const minLen = allowLocalDevKey ? 16 : 32;
  if (trimmed.length < minLen) {
    throw new AppError(
      'MASTER_KEY_WEAK',
      `服务端 LUYPAGE_MASTER_KEY 长度不足（生产环境要求至少 32 字节高熵随机密钥，推荐 openssl rand -hex 32）。`,
      503,
    );
  }
  if (!allowLocalDevKey) {
    if (
      trimmed === 'luypage-local-dev-master-key-32b' ||
      FORBIDDEN_MASTER_KEY_PATTERNS.some(re => re.test(trimmed)) ||
      new Set(trimmed).size < 8
    ) {
      throw new AppError(
        'MASTER_KEY_PLACEHOLDER',
        '检测到示例占位符或低熵 LUYPAGE_MASTER_KEY，请更换为 32 字节随机密钥（openssl rand -hex 32）。',
        503,
      );
    }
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
    // Legacy plaintext row compatibility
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

export function sanitizeUpstreamError(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(?:ghp|gho|ghu|ghs|ghr|github_pat)_[A-Za-z0-9_]+/g, '[REDACTED_GITHUB_TOKEN]')
    .replace(/\bsk-[A-Za-z0-9_-]{12,}/g, '[REDACTED_API_KEY]')
    .replace(/([?&](?:token|access_token|api_key|apikey|key|secret|password|auth)=)[^&\s]+/gi, '$1[REDACTED]')
    .replace(/(https?:\/\/)([^/\s:@]+:[^/\s@]+@)/gi, '$1[REDACTED]@')
    .slice(0, 400);
}
