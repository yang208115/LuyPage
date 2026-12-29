import type { WorkloadIdentityPolicy } from '@luypage/contracts';
import type { ConnectorTransport } from '@luypage/persistence';

export interface AppEnv {
  Bindings: ApiBindings;
  Variables: {
    ownerId: string;
    displayName: string;
    isLocal: boolean;
    requestId: string;
    authMode?: 'local' | 'cloudflare-access' | 'mtls';
    spiffeId?: string;
    certificateName?: string;
    role?: string;
    connectorTransport?: ConnectorTransport;
    masterKey?: string;
    previousMasterKey?: string;
    workloadPolicy?: WorkloadIdentityPolicy;
  };
}
