import { createPublicKey, verify as cryptoVerify, X509Certificate } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { DetailedPeerCertificate, PeerCertificate } from 'node:tls';

export type IdentityRole = 'admin' | 'device' | 'workload' | 'personal';

export interface ParsedSpiffeIdentity {
  trustDomain: string;
  role: IdentityRole;
  id: string;
  rawUri: string;
}

export interface RevokedSerialRef {
  caId: string;
  serialHex: string;
}

export interface RevocationSnapshot {
  version: number;
  issuedAt: string;
  parentMap: Record<string, string>;
  retiredIdentities: string[];
  revokedSerials: RevokedSerialRef[];
}

export interface SignedRevocationEnvelope {
  format: 'luyca-revocations-v1';
  payload: string;
  snapshot?: RevocationSnapshot;
  publicKeyBase64: string;
  signatureBase64: string;
}

export const DEFAULT_TRUST_DOMAIN = 'luyca.internal';
export const REVOCATION_DOMAIN_PREFIX = 'LUYCA-REVOCATION-V1\n';

const VALID_ROLES = new Set<IdentityRole>(['admin', 'device', 'workload', 'personal']);
const IMMUTABLE_ID_RE = /^id_[0-9abcdefghjkmnpqrstvwxyz]{26}$/;

// ASN.1 SPKI prefix for raw 32-byte Ed25519 public key (RFC 8410 OID 1.3.101.112)
const ED25519_SPKI_PREFIX = Buffer.from('302a300506032b6570032100', 'hex');

export class LuycaVerificationError extends Error {
  public readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'LuycaVerificationError';
    this.code = code;
  }
}

export function parseSpiffeUri(
  rawUri: string,
  expectedTrustDomain: string = DEFAULT_TRUST_DOMAIN,
): ParsedSpiffeIdentity {
  let parsed: URL;
  try {
    parsed = new URL(rawUri);
  } catch {
    throw new LuycaVerificationError('INVALID_SPIFFE_URI', `Malformed SPIFFE URI: ${rawUri}`);
  }

  if (parsed.protocol !== 'spiffe:' || parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new LuycaVerificationError(
      'INVALID_SPIFFE_URI',
      'SPIFFE URI must not include credentials, query parameters, or fragments',
    );
  }
  if (parsed.hostname !== expectedTrustDomain || parsed.port !== '') {
    throw new LuycaVerificationError(
      'UNEXPECTED_TRUST_DOMAIN',
      `Unexpected SPIFFE trust domain "${parsed.host}" (expected "${expectedTrustDomain}")`,
    );
  }

  const segments = parsed.pathname.replace(/^\//, '').split('/');
  const roleCandidate = segments[0];
  const id = segments[1];
  if (segments.length !== 2 || !roleCandidate || !id) {
    throw new LuycaVerificationError('INVALID_SPIFFE_PATH', `Invalid SPIFFE path "${parsed.pathname}"`);
  }
  if (!VALID_ROLES.has(roleCandidate as IdentityRole)) {
    throw new LuycaVerificationError('INVALID_IDENTITY_ROLE', `Unsupported identity role "${roleCandidate}"`);
  }
  if (!IMMUTABLE_ID_RE.test(id)) {
    throw new LuycaVerificationError('INVALID_IDENTITY_ID', `Malformed immutable identity ID "${id}"`);
  }

  const role = roleCandidate as IdentityRole;
  const canonical = `spiffe://${expectedTrustDomain}/${role}/${id}`;
  if (rawUri !== canonical) {
    throw new LuycaVerificationError('NON_CANONICAL_SPIFFE_URI', `Non-canonical SPIFFE URI "${rawUri}"`);
  }

  return {
    trustDomain: expectedTrustDomain,
    role,
    id,
    rawUri: canonical,
  };
}

export function extractPeerIdentity(
  peer: PeerCertificate | DetailedPeerCertificate | Buffer | string,
  expectedTrustDomain: string = DEFAULT_TRUST_DOMAIN,
): { identity: ParsedSpiffeIdentity; serialHex: string } {
  let x509: X509Certificate;
  if (Buffer.isBuffer(peer) || typeof peer === 'string') {
    x509 = new X509Certificate(peer);
  } else if (peer && Buffer.isBuffer(peer.raw) && peer.raw.length > 0) {
    x509 = new X509Certificate(peer.raw);
  } else {
    throw new LuycaVerificationError('MISSING_PEER_CERT', 'No mTLS client certificate presented');
  }

  if (x509.ca) {
    throw new LuycaVerificationError('CA_CERT_FORBIDDEN', 'CA certificate cannot authenticate as a leaf identity');
  }

  const sanRaw = x509.subjectAltName ?? '';
  const entries = sanRaw
    .split(',')
    .map(entry => entry.trim())
    .filter(Boolean);
  const uriEntries = entries.filter(entry => entry.startsWith('URI:'));
  const firstUri = uriEntries[0];
  if (uriEntries.length !== 1 || !firstUri) {
    throw new LuycaVerificationError(
      'INVALID_URI_SAN_COUNT',
      `Identity certificate must carry exactly 1 URI SAN (found ${uriEntries.length})`,
    );
  }

  const rawUri = firstUri.slice('URI:'.length).trim();
  const identity = parseSpiffeUri(rawUri, expectedTrustDomain);
  const serialHex = normalizeSerialHex(x509.serialNumber);

  return { identity, serialHex };
}

export function verifyRevocationEnvelope(
  envelopeInput: SignedRevocationEnvelope | string,
  trustedEd25519PublicKeyBase64: string,
): RevocationSnapshot {
  let env: SignedRevocationEnvelope;
  try {
    env = typeof envelopeInput === 'string' ? (JSON.parse(envelopeInput) as SignedRevocationEnvelope) : envelopeInput;
  } catch {
    throw new LuycaVerificationError('INVALID_ENVELOPE_JSON', 'Revocation envelope must be valid JSON');
  }

  if (!env || env.format !== 'luyca-revocations-v1' || typeof env.payload !== 'string') {
    throw new LuycaVerificationError('INVALID_ENVELOPE_FORMAT', 'Unsupported LuyCA revocation envelope format');
  }

  const expectedKey = trustedEd25519PublicKeyBase64.trim();
  if (!expectedKey) {
    throw new LuycaVerificationError('MISSING_TRUSTED_KEY', 'Trusted Ed25519 public key is required');
  }
  if (env.publicKeyBase64 && env.publicKeyBase64.trim() !== expectedKey) {
    throw new LuycaVerificationError('SIGNER_KEY_MISMATCH', 'Envelope public key does not match trusted LuyCA key');
  }

  const rawPub = Buffer.from(expectedKey, 'base64');
  if (rawPub.length !== 32) {
    throw new LuycaVerificationError('INVALID_PUBLIC_KEY', 'Ed25519 public key must be 32 bytes');
  }
  const sig = Buffer.from(env.signatureBase64 ?? '', 'base64');
  if (sig.length !== 64) {
    throw new LuycaVerificationError('INVALID_SIGNATURE', 'Ed25519 signature must be 64 bytes');
  }

  const pubKeyObj = createPublicKey({
    key: Buffer.concat([ED25519_SPKI_PREFIX, rawPub]),
    format: 'der',
    type: 'spki',
  });

  const message = Buffer.from(REVOCATION_DOMAIN_PREFIX + env.payload, 'utf8');
  if (!cryptoVerify(null, message, pubKeyObj, sig)) {
    throw new LuycaVerificationError(
      'SIGNATURE_VERIFICATION_FAILED',
      'Revocation snapshot Ed25519 signature verification failed',
    );
  }

  const snapshot = JSON.parse(env.payload) as RevocationSnapshot;
  if (
    typeof snapshot.version !== 'number' ||
    !Number.isInteger(snapshot.version) ||
    snapshot.version < 1 ||
    typeof snapshot.issuedAt !== 'string'
  ) {
    throw new LuycaVerificationError('INVALID_SNAPSHOT_PAYLOAD', 'Malformed revocation snapshot payload');
  }

  return {
    version: snapshot.version,
    issuedAt: snapshot.issuedAt,
    parentMap: snapshot.parentMap ?? {},
    retiredIdentities: snapshot.retiredIdentities ?? [],
    revokedSerials: snapshot.revokedSerials ?? [],
  };
}

export interface RevocationGuardOptions {
  trustedPublicKeyBase64: string;
  cacheFilePath: string;
  trustDomain?: string;
}

export interface PeerAuthorizationOptions {
  allowedRoles?: IdentityRole[];
  expectedIdentityId?: string;
}

export class RevocationGuard {
  private readonly trustedPublicKeyBase64: string;
  private readonly cacheFilePath: string;
  private readonly trustDomain: string;

  private currentSnapshot: RevocationSnapshot | null = null;
  private retiredSet = new Set<string>();
  private revokedSerialSet = new Set<string>();

  constructor(options: RevocationGuardOptions) {
    this.trustedPublicKeyBase64 = options.trustedPublicKeyBase64.trim();
    this.cacheFilePath = options.cacheFilePath;
    this.trustDomain = options.trustDomain ?? DEFAULT_TRUST_DOMAIN;
  }

  async loadFromDisk(): Promise<RevocationSnapshot | null> {
    try {
      const raw = await readFile(this.cacheFilePath, 'utf8');
      const snap = verifyRevocationEnvelope(raw, this.trustedPublicKeyBase64);
      this.applySnapshot(snap);
      return snap;
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return null;
      }
      throw err;
    }
  }

  async ingestEnvelope(envelopeInput: SignedRevocationEnvelope | string): Promise<RevocationSnapshot> {
    const rawJson = typeof envelopeInput === 'string' ? envelopeInput : JSON.stringify(envelopeInput);
    const incoming = verifyRevocationEnvelope(rawJson, this.trustedPublicKeyBase64);

    if (this.currentSnapshot && incoming.version < this.currentSnapshot.version) {
      throw new LuycaVerificationError(
        'ROLLBACK_DETECTED',
        `Rejected rollback snapshot v${incoming.version} (current local version is v${this.currentSnapshot.version})`,
      );
    }

    if (!this.currentSnapshot || incoming.version > this.currentSnapshot.version) {
      this.applySnapshot(incoming);
      await mkdir(path.dirname(this.cacheFilePath), { recursive: true });
      const tmpFile = `${this.cacheFilePath}.tmp.${process.pid}`;
      await writeFile(tmpFile, rawJson, { mode: 0o600 });
      await rename(tmpFile, this.cacheFilePath);
    }

    return incoming;
  }

  getSnapshot(): RevocationSnapshot | null {
    return this.currentSnapshot;
  }

  isIdentityRevoked(spiffeUri: string): boolean {
    if (this.retiredSet.has(spiffeUri)) {
      return true;
    }
    const parentMap = this.currentSnapshot?.parentMap;
    if (!parentMap) {
      return false;
    }
    const visited = new Set<string>([spiffeUri]);
    let cursor: string | undefined = parentMap[spiffeUri];
    while (cursor && !visited.has(cursor)) {
      if (this.retiredSet.has(cursor)) {
        return true;
      }
      visited.add(cursor);
      cursor = parentMap[cursor];
    }
    return false;
  }

  isSerialRevoked(serialHex: string): boolean {
    return this.revokedSerialSet.has(normalizeSerialHex(serialHex));
  }

  authorizePeer(
    peer: PeerCertificate | DetailedPeerCertificate | Buffer | string,
    opts: PeerAuthorizationOptions = {},
  ): ParsedSpiffeIdentity {
    const { identity, serialHex } = extractPeerIdentity(peer, this.trustDomain);

    if (this.isSerialRevoked(serialHex)) {
      throw new LuycaVerificationError('CERT_REVOKED', `Certificate serial ${serialHex} is revoked`);
    }
    if (this.isIdentityRevoked(identity.rawUri)) {
      throw new LuycaVerificationError(
        'IDENTITY_RETIRED',
        `Identity ${identity.rawUri} (or its parent host) is retired`,
      );
    }
    if (opts.allowedRoles && opts.allowedRoles.length > 0 && !opts.allowedRoles.includes(identity.role)) {
      throw new LuycaVerificationError(
        'ROLE_FORBIDDEN',
        `Identity role "${identity.role}" is not permitted (allowed: ${opts.allowedRoles.join(', ')})`,
      );
    }
    if (opts.expectedIdentityId && identity.id !== opts.expectedIdentityId) {
      throw new LuycaVerificationError(
        'IDENTITY_MISMATCH',
        `Peer identity ${identity.id} cannot act on behalf of ${opts.expectedIdentityId}`,
      );
    }

    return identity;
  }

  private applySnapshot(snap: RevocationSnapshot): void {
    this.currentSnapshot = snap;
    this.retiredSet = new Set(snap.retiredIdentities);
    this.revokedSerialSet = new Set(snap.revokedSerials.map(item => normalizeSerialHex(item.serialHex)));
  }
}

export function normalizeSerialHex(serial: string): string {
  const clean = serial.trim().toLowerCase().replace(/^0x/, '').replace(/:/g, '');
  return clean.replace(/^0+(?=[0-9a-f])/, '');
}
