import { AppError, type SubscriptionTrafficSnapshot } from '@luypage/contracts';
import type { Hono } from 'hono';
import type { AppEnv } from './context';

export interface SubscriptionTrafficReader {
  read(): Promise<SubscriptionTrafficSnapshot>;
}

export function registerSubscriptionTrafficRoutes(
  app: Hono<AppEnv>,
  reader?: SubscriptionTrafficReader,
): void {
  app.get('/api/subscription-traffic', async c => {
    if (!reader) {
      throw new AppError('SUBSCRIPTION_TRAFFIC_UNAVAILABLE', '当前部署未配置订阅流量读取器。', 503);
    }
    try {
      return c.json(await reader.read());
    } catch {
      throw new AppError('SUBSCRIPTION_TRAFFIC_FAILED', '暂时无法读取订阅流量，请检查 sub-store 容器状态。', 502);
    }
  });
}
