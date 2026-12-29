import {
  CF_FREE_LIMITS,
  type CloudflareAccountUsage,
  type WorkerUsage,
  type DatabaseUsage,
} from '@luypage/contracts';
import type { ConnectorRequestOptions, ConnectorTransport } from './integrations';

type MetricRow = {
  dimensions: Record<string, string>;
  sum?: Record<string, number>;
  max?: Record<string, number>;
};
const series = () => Array<number>(24).fill(0);
const limit = 1000;
const datasets = {
  workersInvocationsAdaptive: ['scriptName', 'requests errors cpuTimeUs'],
  d1AnalyticsAdaptiveGroups: ['databaseId', 'rowsRead rowsWritten'],
  d1StorageAdaptiveGroups: ['databaseId', 'databaseSizeBytes'],
} as const;

export async function readAccountUsage(
  account: { id: string; name: string },
  baseUrl: string,
  send: ConnectorTransport,
  auth: Pick<ConnectorRequestOptions, 'authMode' | 'credentials'>,
  now: string,
): Promise<CloudflareAccountUsage> {
  const warnings: string[] = [];
  const until = now.slice(0, 19) + 'Z';
  const midnight = now.slice(0, 10) + 'T00:00:00Z';
  async function fetchRows(key: keyof typeof datasets, title: string): Promise<MetricRow[] | null> {
    const storage = key === 'd1StorageAdaptiveGroups';
    const since = storage
      ? new Date(Date.parse(until) - 86400000).toISOString().slice(0, 19) + 'Z'
      : midnight;
    const [dimension, fields] = datasets[key];
    const query =
      'query($id: string!, $since: Time!, $until: Time!) { viewer { accounts(filter:{accountTag:$id}) { ' +
      key +
      '(limit:' +
      limit +
      ', filter:{datetime_geq:$since,datetime_lt:$until}) { dimensions { ' +
      dimension +
      ' datetimeHour } ' +
      (storage ? 'max' : 'sum') +
      ' { ' +
      fields +
      ' } } } } }';
    try {
      const response = await send({
        ...auth,
        method: 'POST',
        url: baseUrl + '/graphql',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query, variables: { id: account.id, since, until } }),
      });
      const body = JSON.parse(response.text);
      const rows: MetricRow[] = body?.data?.viewer?.accounts?.[0]?.[key];
      if (
        [401, 403].includes(response.status) ||
        /not authorized|authorization denied|permission|access denied/i.test(
          JSON.stringify(body?.errors),
        )
      ) {
        warnings.push(title + '无权限，请为该账户开启 Account Analytics Read');
        return null;
      }
      if (!response.ok || body?.errors?.length || !Array.isArray(rows)) throw Error();
      if (rows.length >= limit) {
        warnings.push(title + '达到查询上限，已暂停该项额度判断');
        return null;
      }
      if (
        rows.some(
          (r) =>
            typeof r?.dimensions?.[dimension] !== 'string' ||
            !r.dimensions[dimension] ||
            !Number.isFinite(Date.parse(r.dimensions.datetimeHour ?? '')) ||
            fields.split(' ').some((k) => {
              const n = (storage ? r.max : r.sum)?.[k];
              return typeof n !== 'number' || !Number.isFinite(n) || n < 0;
            }),
        )
      )
        throw Error();
      return rows;
    } catch {
      warnings.push(title + '查询失败，请稍后同步');
      return null;
    }
  }
  async function names() {
    const result = new Map<string, string>();
    try {
      const response = await send({
        ...auth,
        url: baseUrl + '/accounts/' + account.id + '/d1/database?per_page=100',
      });
      if (response.ok) {
        const data = JSON.parse(response.text);
        for (const db of data.result) {
          if (typeof db.uuid === 'string' && typeof db.name === 'string') result.set(db.uuid, db.name);
        }
      }
    } catch {
      /* Database names are optional with an analytics-only token. */
    }
    return result;
  }
  const [calls, sql, storage, dbNames] = await Promise.all([
    fetchRows('workersInvocationsAdaptive', 'Workers'),
    fetchRows('d1AnalyticsAdaptiveGroups', 'D1 读写'),
    fetchRows('d1StorageAdaptiveGroups', 'D1 存储'),
    names(),
  ]);
  const workers = new Map<string, WorkerUsage>();
  for (const r of calls ?? []) {
    const name = r.dimensions.scriptName!;
    const w = workers.get(name) ?? { name, requests: 0, errors: 0, cpuMs: 0, hourly: series() };
    w.requests += r.sum!.requests!;
    w.errors += r.sum!.errors!;
    w.cpuMs += r.sum!.cpuTimeUs! / 1000;
    const h = new Date(r.dimensions.datetimeHour!).getUTCHours();
    w.hourly[h] = w.hourly[h]! + r.sum!.requests!;
    workers.set(name, w);
  }
  const dbs = new Map<string, DatabaseUsage>();
  function database(id: string) {
    if (!dbs.has(id))
      dbs.set(id, {
        id,
        name: dbNames.get(id) ?? id,
        rowsRead: sql ? 0 : null,
        rowsWritten: sql ? 0 : null,
        bytes: null,
        hourly: series(),
      });
    return dbs.get(id)!;
  }
  for (const id of dbNames.keys()) database(id);
  for (const r of sql ?? []) {
    const d = database(r.dimensions.databaseId!);
    d.rowsRead! += r.sum!.rowsRead!;
    d.rowsWritten! += r.sum!.rowsWritten!;
    const h = new Date(r.dimensions.datetimeHour!).getUTCHours();
    d.hourly[h] = d.hourly[h]! + r.sum!.rowsRead! + r.sum!.rowsWritten!;
  }
  // Storage is a gauge. Take the most recent hourly high per database, never sum across hours.
  for (const r of (storage ?? []).sort(
    (a, b) => Date.parse(a.dimensions.datetimeHour!) - Date.parse(b.dimensions.datetimeHour!),
  )) {
    database(r.dimensions.databaseId!).bytes = r.max!.databaseSizeBytes!;
  }
  const databases = [...dbs.values()];
  const scripts = [...workers.values()].sort((a, b) => b.requests - a.requests);
  if (storage && databases.some((d) => d.bytes === null)) warnings.push('部分 D1 数据库缺少存储样本');
  return {
    ...account,
    workers: calls ? scripts : null,
    databases,
    warnings,
    totals: {
      requests: calls ? scripts.reduce((n, w) => n + w.requests, 0) : null,
      reads: sql ? databases.reduce((n, d) => n + d.rowsRead!, 0) : null,
      writes: sql ? databases.reduce((n, d) => n + d.rowsWritten!, 0) : null,
      storage:
        storage?.length && databases.every((d) => d.bytes !== null)
          ? databases.reduce((n, d) => n + d.bytes!, 0)
          : null,
    },
  };
}

export function quotaChecks(account: CloudflareAccountUsage, enabled: boolean) {
  return (Object.keys(CF_FREE_LIMITS) as (keyof typeof CF_FREE_LIMITS)[]).flatMap((key) => {
    const value = account.totals[key];
    if (value === null && enabled) return [];
    const { title, limit } = CF_FREE_LIMITS[key];
    const ratio = enabled && value !== null ? value / limit : 0;
    return [{ dedupKey: 'cloudflare:quota:' + account.id + ':' + key, title, ratio }];
  });
}
