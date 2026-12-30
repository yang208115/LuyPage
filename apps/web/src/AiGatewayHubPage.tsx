import { Button } from '@/components/ui/button';
import { useIntegrationsOverview, useSubscriptionTraffic } from './data';
import { MetapiHubPage } from './MetapiHubPage';
import type { AiGateway } from './NavigationState';
import { Sub2apiHubPage } from './Sub2apiHubPage';
import { ErrorNotice } from './ui';
import { SubscriptionTrafficPanel } from './SubscriptionTrafficPanel';

export function AiGatewayHubPage({
  gateway,
  onSelect,
  onOpenSettings,
  ...actions
}: {
  gateway?: AiGateway;
  onSelect: (provider: AiGateway) => void;
  onOpenSettings: (provider: AiGateway) => void;
  onOpenCommandPalette: () => void;
  onNotify: (message: string) => void;
}) {
  const overview = useIntegrationsOverview();
  const subscriptionTraffic = useSubscriptionTraffic();
  const data = overview.data;
  const sub2api = data?.connections.find(item => item.provider === 'sub2api');
  const hasMetapi = data?.connections.some(item => item.provider === 'metapi' && item.enabled);
  const active = gateway ?? (sub2api?.enabled && !hasMetapi ? 'sub2api' : 'metapi');
  const openSettings = () => onOpenSettings(active);

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4">
      <SubscriptionTrafficPanel
        snapshot={subscriptionTraffic.data ?? null}
        error={subscriptionTraffic.error}
        pending={subscriptionTraffic.isFetching}
        onRefresh={() => void subscriptionTraffic.refetch()}
      />
      <div role="group" aria-label="选择 AI 网关" className="glass-surface flex w-fit gap-1 rounded-xl p-1">
        {(['metapi', 'sub2api'] as const).map(provider => (
          <Button
            key={provider}
            size="sm"
            variant={active === provider ? 'default' : 'ghost'}
            aria-pressed={active === provider}
            onClick={() => active !== provider && onSelect(provider)}
          >
            {provider === 'metapi' ? 'Metapi' : 'Sub2API'}
          </Button>
        ))}
      </div>
      <ErrorNotice error={overview.error} retry={() => void overview.refetch()} />
      {overview.isPending && <p role="status" className="text-sm">正在读取网关数据…</p>}
      {data && (active === 'sub2api' ? (
        <Sub2apiHubPage
          connection={sub2api}
          snapshot={data.sub2api}
          onOpenSettings={openSettings}
          {...actions}
        />
      ) : (
        <MetapiHubPage snapshot={data.metapi} onOpenSettings={openSettings} {...actions} />
      ))}
    </div>
  );
}
