import type { GithubThread } from '@luypage/contracts';
import type { ConnectorResponse } from './integrations';

export const githubHeaders = {
  Accept: 'application/vnd.github+json',
  'X-GitHub-Api-Version': '2022-11-28',
  'User-Agent': 'LuyPage-Workspace/1.0',
};

function parseThread(raw: unknown): GithubThread {
  const item = raw as {
    id?: string;
    updated_at?: string;
    repository?: { full_name?: string };
    subject?: { type?: string; title?: string; url?: string };
    reason?: string;
  };
  const repo = item?.repository?.full_name;
  const subject = item?.subject;
  if (
    typeof item?.id !== 'string' ||
    !/^\d{1,24}$/.test(item.id) ||
    typeof subject?.title !== 'string' ||
    !subject.title ||
    typeof item.updated_at !== 'string' ||
    !Number.isFinite(Date.parse(item.updated_at))
  )
    throw Error();
  const repository = typeof repo === 'string' && /^[\w.-]+\/[\w.-]+$/.test(repo) ? repo : 'GitHub';
  const kind =
    subject.type === 'PullRequest'
      ? 'PR'
      : subject.type === 'Issue'
        ? 'Issue'
        : ['CheckSuite', 'CheckRun', 'WorkflowRun', 'Workflow'].includes(subject.type ?? '')
          ? 'Actions'
          : '其他';
  const number =
    typeof subject.url === 'string' ? subject.url.match(/\/(?:issues|pulls)\/(\d+)$/)?.[1] : null;
  const url =
    number && repository !== 'GitHub' && (kind === 'PR' || kind === 'Issue')
      ? 'https://github.com/' + repository + (kind === 'PR' ? '/pull/' : '/issues/') + number
      : 'https://github.com/notifications?query=' + encodeURIComponent('repo:' + repository);
  return {
    id: item.id,
    repository,
    kind,
    url,
    updatedAt: item.updated_at,
    reason: typeof item.reason === 'string' ? item.reason.slice(0, 64) : 'subscribed',
    title: subject.title.slice(0, 400),
  };
}

export async function fetchThreads(
  getPage: (page: number) => Promise<ConnectorResponse>,
  previous: GithubThread[],
) {
  const result = new Map<string, GithubThread>();
  let warning = 'GitHub 通知查询失败，保留上次未读列表';
  try {
    for (let page = 1; page <= 5; page++) {
      const res = await getPage(page);
      if (!res.ok) {
        warning = 'GitHub 通知 HTTP ' + res.status + '，请检查经典令牌的 notifications 权限和请求频率';
        throw Error();
      }
      const items: unknown = JSON.parse(res.text);
      if (!Array.isArray(items)) throw Error();
      for (const item of items) {
        if (item?.unread === false) continue;
        const thread = parseThread(item);
        result.set(thread.id, thread);
      }
      if (items.length < 100)
        return { threads: [...result.values()], status: 'complete' as const, warning: null };
    }
    return {
      threads: [...result.values()],
      status: 'partial' as const,
      warning: '未读通知仅显示最近 500 条',
    };
  } catch {
    return { threads: previous, status: 'failed' as const, warning };
  }
}
