import { z } from 'zod';
import type { ServiceConnection, ServiceCredentialsInput, Sub2apiSnapshot } from '@luypage/contracts';
import type { ConnectorTransport } from './integrations';

const count = z.number().int().nonnegative();
const statsSchema = z.object({
  today_requests: count,
  today_tokens: count,
  today_actual_cost: z.number(),
  today_cost: z.number(),
  total_requests: count,
  total_tokens: count,
  active_users: count,
  total_users: count,
  total_accounts: count,
  normal_accounts: count,
  error_accounts: count,
  ratelimit_accounts: count,
  overload_accounts: count,
  rpm: z.number().nullish(),
  tpm: z.number().nullish(),
  stats_stale: z.boolean().optional(),
});
const usage = z.object({ requests: count, total_tokens: count });
const trendSchema = z.object({
  trend: z.array(usage.extend({ date: z.iso.date() })).nullable(),
});
const modelsSchema = z.object({
  start_date: z.iso.date(),
  end_date: z.iso.date(),
  models: z.array(usage.extend({ model: z.string(), actual_cost: z.number() })).nullable(),
});
const accountSchema = z.object({
  id: count,
  name: z.string(),
  platform: z.string(),
  status: z.string(),
  schedulable: z.boolean().optional(),
  rate_limit_reset_at: z.string().nullish(),
  overload_until: z.string().nullish(),
  temp_unschedulable_until: z.string().nullish(),
});
const accountsSchema = z.object({ items: z.array(accountSchema), total: count });

function accountStatus(account: z.infer<typeof accountSchema>, now: number) {
  if (account.status !== 'active') return account.status;
  if (Date.parse(account.rate_limit_reset_at ?? '') > now) return 'rate_limited';
  if (Date.parse(account.overload_until ?? '') > now) return 'overloaded';
  if (account.schedulable === false || Date.parse(account.temp_unschedulable_until ?? '') > now) {
    return 'paused';
  }
  return 'active';
}

export async function pullSub2apiSnapshot(
  connection: ServiceConnection,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  fetchedAt: string,
): Promise<{ snapshot: Sub2apiSnapshot; warning: string | null }> {
  const base = connection.baseUrl.replace(/\/api\/v1(?:\/admin)?$/, '');
  async function get<T>(path: string, schema: z.ZodType<T>): Promise<T> {
    const res = await transport({
      url: `${base}/api/v1/admin/${path}`,
      authMode: 'header',
      credentials,
    });
    if (res.status === 401 || res.status === 403) {
      throw new Error('请检查 Sub2API 管理员 API Key 及读取权限。');
    }
    if (!res.ok) throw new Error(`Sub2API ${path} 返回 HTTP ${res.status}`);
    // Do not include upstream messages, credential fields or validation input in errors.
    let raw: unknown;
    try {
      raw = JSON.parse(res.text);
    } catch {
      throw new Error('Sub2API 未返回 JSON，请检查站点地址。');
    }
    const parsed = z.object({ code: z.literal(0), data: schema }).safeParse(raw);
    if (!parsed.success) throw new Error(`Sub2API ${path} 数据格式异常。`);
    return parsed.data.data;
  }

  async function loadAccounts() {
    const entries = new Map<number, { id: number; name: string; platform: string; status: string }>();
    const now = Date.parse(fetchedAt);
    for (let page = 1; page <= 5; page++) {
      const { items, total } = await get(`accounts?page=${page}&page_size=100&lite=true`, accountsSchema);
      const before = entries.size;
      for (const account of items) {
        const { id, name, platform } = account;
        entries.set(id, { id, name, platform, status: accountStatus(account, now) });
      }
      if (entries.size >= total || entries.size === before) break;
    }
    return [...entries.values()];
  }

  const stats = await get('dashboard/stats', statsSchema);
  const [trend, models, accountList] = await Promise.all([
    get('dashboard/trend?granularity=day', trendSchema).catch(() => null),
    get('dashboard/models', modelsSchema).catch(() => null),
    loadAccounts().catch(() => null),
  ]);
  const warnings: string[] = [];
  if (!trend) warnings.push('请求趋势暂不可用');
  if (!models) warnings.push('模型用量暂不可用');
  if (!accountList) warnings.push('账号明细不可用，请检查 accounts.read 权限');
  else if (accountList.length < stats.total_accounts) {
    warnings.push(`仅获取到 ${accountList.length} 个账号，请检查密钥范围或前往控制台查看全部`);
  }

  return {
    warning: warnings.join('。') || null,
    snapshot: {
      connectionId: connection.id,
      connectionName: connection.name,
      browserUrl: connection.browserUrl,
      fetchedAt,
      stats: {
        todayRequests: stats.today_requests,
        todayTokens: stats.today_tokens,
        todayActualCost: stats.today_actual_cost,
        todayCost: stats.today_cost,
        totalRequests: stats.total_requests,
        totalTokens: stats.total_tokens,
        activeUsers: stats.active_users,
        totalUsers: stats.total_users,
        rpm: stats.rpm ?? null,
        tpm: stats.tpm ?? null,
        stale: stats.stats_stale ?? false,
      },
      accounts: {
        total: stats.total_accounts,
        normal: stats.normal_accounts,
        error: stats.error_accounts,
        limited: stats.ratelimit_accounts,
        overloaded: stats.overload_accounts,
      },
      accountList,
      trend: trend ? (trend.trend ?? []).map(row => ({
        date: row.date, requests: row.requests, tokens: row.total_tokens,
      })) : null,
      models: models ? {
        startDate: models.start_date,
        endDate: models.end_date,
        items: (models.models ?? []).sort((a, b) => b.requests - a.requests).map(row => ({
          model: row.model, requests: row.requests, tokens: row.total_tokens, actualCost: row.actual_cost,
        })),
      } : null,
    },
  };
}
