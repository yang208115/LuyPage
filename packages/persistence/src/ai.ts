import {
  AppError,
  assertSafeAiBaseUrl,
  maskApiKey,
  nameKey,
  type AiOrganizeApplyInput,
  type AiOrganizeApplyResult,
  type AiOrganizePlanInput,
  type AiSettings,
  type AiSettingsInput,
  type Group,
  type Tag,
} from '@luypage/contracts';
import type { AiOrganizeContext } from '@luypage/domain';
import { appendPosition } from './bookmarks';
import { decryptSecretText, encryptSecretText, isEncryptedSecretText } from './crypto-vault';
import { conflict, missing, mutate, statement, type SqlValue } from './database';
import { bookmarkColumns, groupDto, groupsQuery, tagDto, tagsQuery, type BookmarkRow, type GroupRow, type TagRow } from './queries';

export interface AiCredentials {
  baseUrl: string;
  apiKey: string;
  model: string;
  updatedAt: string;
}

function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(?:\.[0-9]{1,3}){3}$/.test(host);
}

export async function getAiCredentials(
  db: D1Database,
  ownerId: string,
  masterSecret?: string,
  previousMasterSecret?: string,
): Promise<AiCredentials | null> {
  const row = await statement(
    db,
    'SELECT base_url, api_key, model, updated_at FROM ai_settings WHERE owner_id = ?',
    ownerId,
  ).first<{ base_url: string; api_key: string; model: string; updated_at: string }>();
  if (!row) return null;
  const decryptedKey = await decryptSecretText(
    row.api_key,
    masterSecret,
    previousMasterSecret,
  );
  // Opportunistically upgrade legacy plaintext api_key to AES-256-GCM ciphertext when masterSecret is present
  if (row.api_key && !isEncryptedSecretText(row.api_key) && masterSecret?.trim()) {
    const encrypted = await encryptSecretText(decryptedKey, masterSecret);
    await statement(
      db,
      'UPDATE ai_settings SET api_key = ? WHERE owner_id = ? AND api_key = ?',
      encrypted,
      ownerId,
      row.api_key,
    )
      .run()
      .catch(() => undefined);
  }
  return {
    baseUrl: row.base_url,
    apiKey: decryptedKey,
    model: row.model,
    updatedAt: row.updated_at,
  };
}

export async function getAiSettings(
  db: D1Database,
  ownerId: string,
  masterSecret?: string,
  previousMasterSecret?: string,
): Promise<AiSettings> {
  const credentials = await getAiCredentials(db, ownerId, masterSecret, previousMasterSecret);
  if (!credentials) {
    return {
      configured: false,
      baseUrl: '',
      model: '',
      hasApiKey: false,
      apiKeyHint: null,
      updatedAt: null,
    };
  }
  return {
    configured: true,
    baseUrl: credentials.baseUrl,
    model: credentials.model,
    hasApiKey: Boolean(credentials.apiKey),
    apiKeyHint: maskApiKey(credentials.apiKey),
    updatedAt: credentials.updatedAt,
  };
}

export async function saveAiSettings(
  db: D1Database,
  ownerId: string,
  input: AiSettingsInput,
  allowLocal: boolean,
  masterSecret?: string,
  previousMasterSecret?: string,
): Promise<AiSettings> {
  const parsedUrl = assertSafeAiBaseUrl(input.baseUrl, allowLocal);
  const existing = await getAiCredentials(db, ownerId, masterSecret, previousMasterSecret);
  const existingUrl = existing?.baseUrl ? new URL(existing.baseUrl) : null;
  const originChanged = Boolean(existingUrl && existingUrl.origin !== parsedUrl.origin);
  const tlsDowngraded = Boolean(
    existingUrl && existingUrl.protocol === 'https:' && parsedUrl.protocol === 'http:',
  );

  // Never silently carry an existing API key across an origin change or HTTPS -> HTTP downgrade!
  const reusableExistingKey =
    !originChanged && !tlsDowngraded ? (existing?.apiKey ?? '') : '';

  const apiKey = input.clearApiKey
    ? ''
    : input.apiKey && input.apiKey.length > 0
      ? input.apiKey
      : reusableExistingKey;

  if (!apiKey && !(allowLocal && isLoopbackUrl(parsedUrl))) {
    throw new AppError(
      'VALIDATION_ERROR',
      originChanged
        ? 'AI 接口站点 (Origin) 已变更，请重新填写新站点的 API Key。'
        : '请填写 API Key。',
      422,
    );
  }

  let storedApiKey = '';
  if (apiKey) {
    if (!masterSecret?.trim()) {
      throw new AppError(
        'MASTER_KEY_REQUIRED',
        '服务端未配置 32 字节随机 LUYPAGE_MASTER_KEY 环境变量，禁止明文写入 AI API Key。',
        503,
      );
    }
    storedApiKey = await encryptSecretText(apiKey, masterSecret);
  }

  const baseUrl = input.baseUrl.trim();
  const model = input.model.trim();
  const now = new Date().toISOString();

  await statement(
    db,
    `INSERT INTO ai_settings (owner_id, base_url, api_key, model, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(owner_id) DO UPDATE SET
       base_url = excluded.base_url,
       api_key = excluded.api_key,
       model = excluded.model,
       updated_at = excluded.updated_at`,
    ownerId,
    baseUrl,
    storedApiKey,
    model,
    now,
  ).run();

  return {
    configured: true,
    baseUrl,
    model,
    hasApiKey: Boolean(apiKey),
    apiKeyHint: maskApiKey(apiKey),
    updatedAt: now,
  };
}

export async function deleteAiSettings(db: D1Database, ownerId: string): Promise<void> {
  await statement(db, 'DELETE FROM ai_settings WHERE owner_id = ?', ownerId).run();
}

export async function loadAiOrganizeContext(
  db: D1Database,
  ownerId: string,
  input: AiOrganizePlanInput,
): Promise<AiOrganizeContext> {
  if (input.scope === 'group' && input.groupId) {
    const exists = await statement(
      db,
      'SELECT 1 FROM groups WHERE owner_id = ? AND id = ?',
      ownerId,
      input.groupId,
    ).first();
    if (!exists) throw missing();
  }

  const where = ['b.owner_id = ?', 'b.deleted_at IS NULL'];
  const args: SqlValue[] = [ownerId];

  if (input.scope === 'ungrouped') {
    where.push('b.group_id IS NULL');
  } else if (input.scope === 'group' && input.groupId) {
    where.push('b.group_id = ?');
    args.push(input.groupId);
  } else if (input.scope === 'selected' && input.bookmarkIds?.length) {
    where.push('b.id IN (SELECT value FROM json_each(?))');
    args.push(JSON.stringify(input.bookmarkIds));
  }

  const results = await db.batch([
    statement(db, groupsQuery, ownerId),
    statement(db, tagsQuery, ownerId),
    statement(db, `SELECT count(*) AS total FROM bookmarks b WHERE ${where.join(' AND ')}`, ...args),
    statement(
      db,
      `SELECT ${bookmarkColumns} FROM bookmarks b WHERE ${where.join(' AND ')} ORDER BY b.position, b.id LIMIT ?`,
      ...args,
      input.limit,
    ),
  ]);

  const groups = (results[0]!.results as unknown as GroupRow[]).map(groupDto);
  const tags = (results[1]!.results as unknown as TagRow[]).map(tagDto);
  const totalInScope = (results[2]!.results[0] as { total: number }).total;
  const rows = results[3]!.results as unknown as BookmarkRow[];

  const groupNameMap = new Map(groups.map(g => [g.id, g.name]));
  const tagNameMap = new Map(tags.map(t => [t.id, t.name]));

  return {
    groups,
    tags,
    totalInScope,
    bookmarks: rows.map(row => {
      const tagIds = JSON.parse(row.tag_ids) as string[];
      return {
        id: row.id,
        version: row.version,
        title: row.title,
        url: row.url,
        note: row.note,
        currentGroupId: row.group_id,
        currentGroupName: row.group_id ? (groupNameMap.get(row.group_id) ?? null) : null,
        currentTags: tagIds
          .map(id => {
            const name = tagNameMap.get(id);
            return name ? { id, name } : null;
          })
          .filter((item): item is { id: string; name: string } => item !== null),
      };
    }),
  };
}

export async function applyAiOrganization(
  db: D1Database,
  ownerId: string,
  input: AiOrganizeApplyInput,
): Promise<AiOrganizeApplyResult> {
  return mutate(db, ownerId, input.operationId, ['ai.organize.apply', input], async state => {
    const bookmarkIds = input.items.map(item => item.bookmarkId);
    const results = await db.batch([
      statement(db, 'SELECT id, name, name_key, position FROM groups WHERE owner_id = ?', ownerId),
      statement(db, 'SELECT id, name, name_key FROM tags WHERE owner_id = ?', ownerId),
      statement(
        db,
        `SELECT b.id, b.version, b.deleted_at, b.group_id, b.position,
         (SELECT json_group_array(tag_id) FROM bookmark_tags WHERE owner_id = b.owner_id AND bookmark_id = b.id) AS tag_ids
         FROM bookmarks b WHERE b.owner_id = ? AND b.id IN (SELECT value FROM json_each(?))`,
        ownerId,
        JSON.stringify(bookmarkIds),
      ),
    ]);

    const existingGroups = results[0]!.results as unknown as { id: string; name: string; name_key: string; position: number }[];
    const existingTags = results[1]!.results as unknown as { id: string; name: string; name_key: string }[];
    const bookmarkRows = results[2]!.results as unknown as Pick<
      BookmarkRow,
      'id' | 'version' | 'deleted_at' | 'group_id' | 'position' | 'tag_ids'
    >[];

    const groupById = new Map(existingGroups.map(g => [g.id, g]));
    const groupByKey = new Map(existingGroups.map(g => [g.name_key, g]));
    const tagById = new Map(existingTags.map(t => [t.id, t]));
    const tagByKey = new Map(existingTags.map(t => [t.name_key, t]));
    const bookmarkById = new Map(bookmarkRows.map(b => [b.id, b]));

    const pendingNewGroups = new Map<string, Group>();
    const pendingNewTags = new Map<string, Tag>();
    let maxGroupPos = existingGroups.reduce((max, g) => Math.max(max, g.position), 0);
    const now = new Date().toISOString();

    const itemResults: AiOrganizeApplyResult['items'] = [];
    const bookmarkUpdates: { id: string; groupId: string | null; position: number }[] = [];
    const tagInserts: { bookmarkId: string; tagId: string }[] = [];
    const nextPositions = new Map<string | null, number>();

    for (const item of input.items) {
      const row = bookmarkById.get(item.bookmarkId);
      if (!row || row.deleted_at !== null) {
        const err = missing();
        itemResults.push({ bookmarkId: item.bookmarkId, success: false, code: err.code, message: err.message });
        continue;
      }
      if (row.version !== item.version) {
        const err = conflict();
        itemResults.push({ bookmarkId: item.bookmarkId, success: false, code: err.code, message: err.message });
        continue;
      }

      // Validate all referenced existing collections before allocating new collections.
      let refError: AppError | null = null;
      if (item.group.mode === 'existing' && !groupById.has(item.group.id)) {
        refError = missing();
      }
      if (!refError) {
        for (const tagTarget of item.addTags) {
          if (tagTarget.mode === 'existing' && !tagById.has(tagTarget.id)) {
            refError = missing();
            break;
          }
        }
      }
      if (refError) {
        itemResults.push({ bookmarkId: item.bookmarkId, success: false, code: refError.code, message: refError.message });
        continue;
      }

      // Compute tentative tag additions and enforce the 20-tag limit before creating new tags.
      const existingTagIds = new Set(JSON.parse(row.tag_ids) as string[]);
      const resolvedTagIds: string[] = [];
      const tentativeNewTagKeys: { key: string; name: string }[] = [];
      const seenResolvedTagIds = new Set<string>();
      const seenPendingNewTagKeys = new Set<string>();

      for (const tagTarget of item.addTags) {
        if (tagTarget.mode === 'existing') {
          if (!existingTagIds.has(tagTarget.id) && !seenResolvedTagIds.has(tagTarget.id)) {
            seenResolvedTagIds.add(tagTarget.id);
            resolvedTagIds.push(tagTarget.id);
          }
        } else {
          const key = nameKey(tagTarget.name);
          const matchedExisting = tagByKey.get(key);
          if (matchedExisting) {
            if (!existingTagIds.has(matchedExisting.id) && !seenResolvedTagIds.has(matchedExisting.id)) {
              seenResolvedTagIds.add(matchedExisting.id);
              resolvedTagIds.push(matchedExisting.id);
            }
          } else {
            const existingPending = pendingNewTags.get(key);
            if (existingPending) {
              if (!seenResolvedTagIds.has(existingPending.id)) {
                seenResolvedTagIds.add(existingPending.id);
                resolvedTagIds.push(existingPending.id);
              }
            } else if (!seenPendingNewTagKeys.has(key)) {
              seenPendingNewTagKeys.add(key);
              tentativeNewTagKeys.push({ key, name: tagTarget.name });
            }
          }
        }
      }

      const addedCount = resolvedTagIds.length + tentativeNewTagKeys.length;
      if (existingTagIds.size + addedCount > 20) {
        itemResults.push({
          bookmarkId: item.bookmarkId,
          success: false,
          code: 'TAG_LIMIT',
          message: '每条收藏最多 20 个标签。',
        });
        continue;
      }

      // Materialize new tags now that this item is guaranteed to succeed.
      for (const newTag of tentativeNewTagKeys) {
        const tagId = crypto.randomUUID();
        pendingNewTags.set(newTag.key, { id: tagId, name: newTag.name, count: 0, version: 1 });
        resolvedTagIds.push(tagId);
      }

      // Resolve target group (materializing a new group only after validation passed).
      let targetGroupId = row.group_id;
      if (item.group.mode === 'ungrouped') {
        targetGroupId = null;
      } else if (item.group.mode === 'existing') {
        targetGroupId = item.group.id;
      } else if (item.group.mode === 'new') {
        const key = nameKey(item.group.name);
        const existingGroup = groupByKey.get(key);
        if (existingGroup) {
          targetGroupId = existingGroup.id;
        } else {
          let created = pendingNewGroups.get(key);
          if (!created) {
            created = { id: crypto.randomUUID(), name: item.group.name, count: 0, createdAt: now, version: 1 };
            pendingNewGroups.set(key, created);
          }
          targetGroupId = created.id;
        }
      }

      const groupChanged = targetGroupId !== row.group_id;
      const tagsChanged = resolvedTagIds.length > 0;

      if (groupChanged || tagsChanged) {
        let position = row.position;
        if (groupChanged) {
          const next = nextPositions.get(targetGroupId) ?? (await appendPosition(db, ownerId, targetGroupId));
          position = next;
          nextPositions.set(targetGroupId, next + 1024);
        }
        bookmarkUpdates.push({ id: item.bookmarkId, groupId: targetGroupId, position });
        for (const tagId of resolvedTagIds) {
          tagInserts.push({ bookmarkId: item.bookmarkId, tagId });
        }
      }

      itemResults.push({ bookmarkId: item.bookmarkId, success: true });
    }

    const statements: D1PreparedStatement[] = [];
    const createdGroups = [...pendingNewGroups.values()];
    const createdTags = [...pendingNewTags.values()];

    for (const group of createdGroups) {
      maxGroupPos += 1024;
      if (!Number.isSafeInteger(maxGroupPos)) {
        throw new AppError('ORDER_CAPACITY', '分组排序空间不足。', 409);
      }
      statements.push(
        statement(
          db,
          'INSERT INTO groups (owner_id, id, name, name_key, position, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          ownerId,
          group.id,
          group.name,
          nameKey(group.name),
          maxGroupPos,
          now,
        ),
      );
    }

    for (const tag of createdTags) {
      statements.push(
        statement(
          db,
          'INSERT INTO tags (owner_id, id, name, name_key, created_at) VALUES (?, ?, ?, ?, ?)',
          ownerId,
          tag.id,
          tag.name,
          nameKey(tag.name),
          now,
        ),
      );
    }

    if (bookmarkUpdates.length > 0) {
      statements.push(
        statement(
          db,
          `WITH changes AS (SELECT value FROM json_each(?))
           UPDATE bookmarks SET
             group_id = json_extract(c.value, '$.groupId'),
             position = json_extract(c.value, '$.position'),
             version = version + 1,
             updated_at = ?
           FROM changes c
           WHERE owner_id = ? AND id = json_extract(c.value, '$.id')`,
          JSON.stringify(bookmarkUpdates),
          now,
          ownerId,
        ),
      );
    }

    if (tagInserts.length > 0) {
      for (let i = 0; i < tagInserts.length; i += 100) {
        const chunk = tagInserts.slice(i, i + 100);
        statements.push(
          statement(
            db,
            `INSERT OR IGNORE INTO bookmark_tags (owner_id, bookmark_id, tag_id)
             SELECT ?, json_extract(value, '$.bookmarkId'), json_extract(value, '$.tagId')
             FROM json_each(?)`,
            ownerId,
            JSON.stringify(chunk),
          ),
        );
      }
    }

    const succeeded = itemResults.filter(item => item.success).length;
    return {
      statements,
      result: {
        items: itemResults,
        succeeded,
        failed: itemResults.length - succeeded,
        createdGroups,
        createdTags,
        revision: state.data_revision + 1,
      },
    };
  });
}
