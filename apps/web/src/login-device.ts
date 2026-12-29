import type { LuycaSnapshot, Session } from '@luypage/contracts';

function displayName(value: unknown) {
  return typeof value === 'string' ? value.trim() : '';
}

export function resolveLoginDevice(
  session: Pick<Session, 'authMode' | 'spiffeId' | 'certificateName'>,
  snapshot?: Pick<LuycaSnapshot, 'trustDomain' | 'identities'> | null,
) {
  const { spiffeId, certificateName } = session;
  if (session.authMode !== 'mtls' || !spiffeId) return null;

  if (
    snapshot &&
    Array.isArray(snapshot.identities) &&
    spiffeId.startsWith(`spiffe://${snapshot.trustDomain}/`)
  ) {
    const findIdentity = (uri: string) => snapshot.identities.find(item => item?.spiffeUri === uri);
    const identity = findIdentity(spiffeId);
    if (identity?.parentId) {
      // The parent may be outside the connector's 200-identity preview.
      const parentUri = `spiffe://${snapshot.trustDomain}/device/${identity.parentId}`;
      const parentName = displayName(identity.parentName) || displayName(findIdentity(parentUri)?.name);
      if (parentName) return { name: parentName, source: 'LuyCA 宿主设备' };
    }
    const name = displayName(identity?.name);
    if (name) return { name, source: 'LuyCA 身份名称' };
  }

  if (certificateName) return { name: certificateName, source: '证书名称' };
  return { name: '未识别设备', source: '未找到对应的 LuyCA 身份名称' };
}
