import { AppError, type ServiceCredentialSummary, type ServiceCredentialsInput } from '@luypage/contracts';

const ENVELOPE_PREFIX = 'v1';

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

async function deriveAesKey(masterSecret: string): Promise<CryptoKey> {
  const trimmed = masterSecret.trim();
  if (trimmed.length < 16) {
    throw new AppError(
      'MASTER_KEY_REQUIRED',
      '服务端未配置足够强度的 LUYPAGE_MASTER_KEY（至少 16 字符），无法加密保存外部服务凭据。',
      503,
    );
  }
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`luypage-vault-v1:${trimmed}`));
  return crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

export function summarizeCredentials(creds: ServiceCredentialsInput | null | undefined): ServiceCredentialSummary {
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

export async function decryptCredentials(
  envelope: string,
  masterSecret: string,
): Promise<ServiceCredentialsInput> {
  const parts = envelope.split(':');
  if (parts.length !== 3 || parts[0] !== ENVELOPE_PREFIX || !parts[1] || !parts[2]) {
    throw new AppError('VAULT_CORRUPTED', '已保存的服务凭据格式无效，请重新填写凭据。', 500);
  }
  const key = await deriveAesKey(masterSecret);
  const iv = fromBase64(parts[1]);
  const ciphertext = fromBase64(parts[2]);
  try {
    const decrypted = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext);
    return JSON.parse(new TextDecoder().decode(decrypted)) as ServiceCredentialsInput;
  } catch {
    throw new AppError(
      'VAULT_DECRYPT_FAILED',
      '无法解密外部服务凭据（LUYPAGE_MASTER_KEY 可能已变更），请重新配置连接凭据。',
      500,
    );
  }
}
