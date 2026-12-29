import { describe, expect, it } from 'vitest';
import { resolveLoginDevice } from '../../apps/web/src/login-device';

const trustDomain = 'luyca.internal';
const identity = {
  id: 'id_01arz3ndektsv4rrffq69g5fav',
  role: 'admin',
  spiffeUri: 'spiffe://luyca.internal/admin/id_01arz3ndektsv4rrffq69g5fav',
  name: '书房电脑',
  parentId: '',
  description: '',
  status: 'active',
  activeCertCount: 1,
};
const session = {
  authMode: 'mtls' as const,
  spiffeId: identity.spiffeUri,
  certificateName: '旧名称',
};

describe('当前登录设备', () => {
  it('按完整 SPIFFE URI 匹配，忽略相同 ID 的其他角色和信任域', () => {
    const identities = [
      { ...identity, spiffeUri: session.spiffeId.replace('/admin/', '/personal/'), name: '手机' },
      { ...identity, spiffeUri: session.spiffeId.replace(trustDomain, 'other.internal'), name: '其他电脑' },
      identity,
    ];
    expect(resolveLoginDevice(session, { trustDomain, identities })?.name).toBe('书房电脑');
    expect(resolveLoginDevice(session, { trustDomain: 'other.internal', identities })?.name).toBe('旧名称');
  });

  it('旧快照没有 parentName 时也能通过宿主 SPIFFE 找到电脑', () => {
    const id = 'id_01arz3ndektsv4rrffq69g5fcx';
    const identities = [
      { ...identity, parentId: id },
      { ...identity, role: 'device', id, spiffeUri: `spiffe://${trustDomain}/device/${id}`, name: '工作站' },
    ];
    expect(resolveLoginDevice(session, { trustDomain, identities })?.name).toBe('工作站');
  });

  it('缺少身份列表时使用证书名称，缺少名称时不猜测设备', () => {
    expect(resolveLoginDevice(session, null)?.name).toBe('旧名称');
    expect(resolveLoginDevice({ ...session, certificateName: undefined })?.name).toBe('未识别设备');
    expect(resolveLoginDevice({ ...session, authMode: 'local' })).toBeNull();
    expect(resolveLoginDevice({ ...session, spiffeId: undefined })).toBeNull();
  });
});
