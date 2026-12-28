import {
  homepageColumns,
  MAX_HOMEPAGE_PIN_SLOT,
  SINGLETON_WIDGET_TYPES,
  widgetDefaultSize,
  widgetMinimumSize,
  type HomepageDevice,
  type HomepageLayout,
  type HomepageLayoutProfile,
  type HomepagePreferences,
  type WidgetType,
  type WorkspaceLayout,
  type WorkspaceLayoutProfile,
  type WorkspaceTemplate,
  type WorkspaceWidgetConfig,
  type WorkspaceWidgetItem,
} from '@luypage/contracts';
import { mergePinnedOrder } from './homepage-layout';

export const widgetsOverlap = (
  a: Pick<WorkspaceWidgetItem, 'x' | 'y' | 'w' | 'h'>,
  b: Pick<WorkspaceWidgetItem, 'x' | 'y' | 'w' | 'h'>,
): boolean => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;

export function clampWidgetItem(item: WorkspaceWidgetItem, device: HomepageDevice): WorkspaceWidgetItem {
  const columns = homepageColumns(device);
  const min = widgetMinimumSize(item.type, device);
  const w = Math.max(min.w, Math.min(columns, Math.round(item.w)));
  const h = Math.max(min.h, Math.min(24, Math.round(item.h)));
  const x = Math.max(0, Math.min(columns - w, Math.round(item.x)));
  const y = Math.max(0, Math.min(100_000, Math.round(item.y)));
  return { ...item, x, y, w, h };
}

export function placeWorkspaceWidget(
  profile: WorkspaceLayoutProfile,
  moved: WorkspaceWidgetItem,
  device: HomepageDevice,
): WorkspaceLayoutProfile {
  const clampedTarget = clampWidgetItem(moved, device);
  const placed: WorkspaceWidgetItem[] = [clampedTarget];
  const others = profile.items
    .filter(item => item.id !== moved.id)
    .map(item => clampWidgetItem(item, device))
    .sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id));

  for (const item of others) {
    let collisions = placed.filter(other => widgetsOverlap(item, other));
    while (collisions.length > 0) {
      item.y = Math.max(...collisions.map(other => other.y + other.h));
      collisions = placed.filter(other => widgetsOverlap(item, other));
    }
    placed.push(item);
  }

  const byId = new Map(placed.map(item => [item.id, item]));
  const exists = profile.items.some(item => item.id === moved.id);
  const orderedIds = exists ? profile.items.map(item => item.id) : [...profile.items.map(item => item.id), moved.id];
  return {
    ...profile,
    items: orderedIds.map(id => byId.get(id)!),
  };
}

export function addWorkspaceWidget(
  profile: WorkspaceLayoutProfile,
  type: WidgetType,
  device: HomepageDevice,
  options?: { id?: string; config?: WorkspaceWidgetConfig },
): WorkspaceLayoutProfile {
  if (SINGLETON_WIDGET_TYPES.includes(type) && profile.items.some(item => item.type === type)) {
    return profile;
  }

  const columns = homepageColumns(device);
  const size = widgetDefaultSize(type, device);
  const w = Math.min(columns, size.w);
  const h = size.h;

  // Scan row-by-row for the first open slot that fits without pushing existing widgets.
  const maxY = profile.items.reduce((acc, item) => Math.max(acc, item.y + item.h), 0);
  let targetX = 0;
  let targetY = maxY;
  let found = false;

  for (let y = 0; y <= maxY && !found; y++) {
    for (let x = 0; x <= columns - w; x++) {
      const candidate = { x, y, w, h };
      if (!profile.items.some(existing => widgetsOverlap(candidate, existing))) {
        targetX = x;
        targetY = y;
        found = true;
        break;
      }
    }
  }

  const baseId =
    options?.id ??
    (SINGLETON_WIDGET_TYPES.includes(type)
      ? type === 'core.search' ||
        type === 'core.clock' ||
        type === 'core.calendar' ||
        type === 'bookmarks.favorites'
        ? type.split('.')[1]!
        : `widget:${type.replace('.', '-')}`
      : `widget:${type.replace('.', '-')}-${crypto.randomUUID().slice(0, 8)}`);

  const item: WorkspaceWidgetItem = clampWidgetItem(
    {
      id: baseId,
      type,
      x: targetX,
      y: targetY,
      w,
      h,
      ...(options?.config ? { config: options.config } : {}),
    },
    device,
  );

  return {
    ...profile,
    items: [...profile.items, item],
  };
}

export function removeWorkspaceWidget(profile: WorkspaceLayoutProfile, instanceId: string): WorkspaceLayoutProfile {
  if (!profile.items.some(item => item.id === instanceId)) return profile;
  return {
    ...profile,
    items: profile.items.filter(item => item.id !== instanceId),
  };
}

export function legacyTileToWidget(
  legacyId: string,
  coords: { x: number; y: number; w: number; h: number },
): WorkspaceWidgetItem | null {
  switch (legacyId) {
    case 'search':
      return { id: 'search', type: 'core.search', ...coords };
    case 'clock':
      return { id: 'clock', type: 'core.clock', ...coords };
    case 'calendar':
      return { id: 'calendar', type: 'core.calendar', ...coords };
    case 'weather':
      return { id: 'weather', type: 'core.weather', ...coords };
    case 'memo':
      return { id: 'memo', type: 'efficiency.memo', ...coords, config: { onlyPinnedMemos: false } };
    case 'favorites':
      return { id: 'favorites', type: 'bookmarks.favorites', ...coords };
    case 'ungrouped':
      return { id: 'ungrouped', type: 'bookmarks.folder', ...coords, config: { groupId: null } };
    default:
      if (legacyId.startsWith('folder:')) {
        const groupId = legacyId.slice('folder:'.length);
        if (groupId) {
          return { id: legacyId, type: 'bookmarks.folder', ...coords, config: { groupId } };
        }
      }
      return null;
  }
}

export function upgradeV1ProfileToV2(
  v1: HomepageLayoutProfile,
  device: HomepageDevice,
  preferences?: Pick<HomepagePreferences, 'showClock' | 'showCalendar' | 'showWeather' | 'showMemo'>,
): WorkspaceLayoutProfile {
  const items: WorkspaceWidgetItem[] = [];
  for (const tile of v1.items) {
    if (preferences) {
      if (tile.id === 'clock' && !preferences.showClock) continue;
      if (tile.id === 'calendar' && !preferences.showCalendar) continue;
      if (tile.id === 'weather' && !preferences.showWeather) continue;
      if (tile.id === 'memo' && !preferences.showMemo) continue;
    }
    const mapped = legacyTileToWidget(tile.id, { x: tile.x, y: tile.y, w: tile.w, h: tile.h });
    if (mapped) items.push(clampWidgetItem(mapped, device));
  }
  return {
    items,
    pinnedOrder: [...v1.pinnedOrder],
    ...(v1.pinnedSlots ? { pinnedSlots: [...v1.pinnedSlots] } : {}),
    ...(v1.pinnedSizes ? { pinnedSizes: { ...v1.pinnedSizes } } : {}),
  };
}

export function upgradeV1LayoutToV2(
  v1: HomepageLayout,
  preferences?: Pick<HomepagePreferences, 'showClock' | 'showCalendar' | 'showWeather' | 'showMemo'>,
): WorkspaceLayout {
  return {
    version: 2,
    desktop: v1.desktop ? upgradeV1ProfileToV2(v1.desktop, 'desktop', preferences) : null,
    mobile: v1.mobile ? upgradeV1ProfileToV2(v1.mobile, 'mobile', preferences) : null,
  };
}

export function templateWorkspaceProfile(
  template: WorkspaceTemplate,
  device: HomepageDevice,
  folderGroupIds: (string | null)[],
  pinnedIds: string[],
): WorkspaceLayoutProfile {
  const columns = homepageColumns(device);
  const basePins = {
    pinnedOrder: [...pinnedIds],
    pinnedSlots: pinnedIds.map((_, idx) => idx),
    pinnedSizes: {} as Record<string, number>,
  };

  if (template === 'blank') {
    return {
      items: [
        clampWidgetItem(
          {
            id: 'search',
            type: 'core.search',
            x: device === 'desktop' ? 3 : 0,
            y: 0,
            w: device === 'desktop' ? 6 : 4,
            h: 1,
          },
          device,
        ),
      ],
      ...basePins,
    };
  }

  if (template === 'ops') {
    const items: WorkspaceWidgetItem[] = device === 'desktop'
      ? [
          { id: 'search', type: 'core.search', x: 3, y: 0, w: 6, h: 1 },
          { id: 'widget:nekops-overview', type: 'nekops.overview', x: 0, y: 2, w: 4, h: 4 },
          { id: 'widget:luyca-overview', type: 'luyca.overview', x: 4, y: 2, w: 4, h: 4 },
          { id: 'widget:nekops-renewals', type: 'nekops.renewals', x: 8, y: 2, w: 4, h: 4 },
          { id: 'widget:todos-high', type: 'efficiency.todos', x: 0, y: 6, w: 6, h: 4, config: { title: '运维待办与巡检', todoFilter: 'high' } },
          { id: 'widget:memo-ops', type: 'efficiency.memo', x: 6, y: 6, w: 6, h: 4, config: { title: '排障与运维笔记', onlyPinnedMemos: true } },
        ]
      : [
          { id: 'search', type: 'core.search', x: 0, y: 0, w: 4, h: 1 },
          { id: 'widget:nekops-overview', type: 'nekops.overview', x: 0, y: 2, w: 4, h: 4 },
          { id: 'widget:luyca-overview', type: 'luyca.overview', x: 0, y: 6, w: 4, h: 4 },
          { id: 'widget:nekops-renewals', type: 'nekops.renewals', x: 0, y: 10, w: 4, h: 4 },
          { id: 'widget:todos-high', type: 'efficiency.todos', x: 0, y: 14, w: 4, h: 4, config: { title: '运维待办与巡检', todoFilter: 'high' } },
        ];
    return { items: items.map(i => clampWidgetItem(i, device)), ...basePins };
  }

  if (template === 'dev') {
    const items: WorkspaceWidgetItem[] = device === 'desktop'
      ? [
          { id: 'search', type: 'core.search', x: 3, y: 0, w: 6, h: 1 },
          { id: 'widget:github-activity', type: 'github.activity', x: 0, y: 2, w: 7, h: 4 },
          { id: 'widget:todos-dev', type: 'efficiency.todos', x: 7, y: 2, w: 5, h: 4, config: { title: '开发任务清单', todoFilter: 'all' } },
          { id: 'widget:memo-dev', type: 'efficiency.memo', x: 0, y: 6, w: 5, h: 4, config: { title: '技术备忘与草稿' } },
          { id: 'favorites', type: 'bookmarks.favorites', x: 5, y: 6, w: 7, h: 4 },
        ]
      : [
          { id: 'search', type: 'core.search', x: 0, y: 0, w: 4, h: 1 },
          { id: 'widget:github-activity', type: 'github.activity', x: 0, y: 2, w: 4, h: 4 },
          { id: 'widget:todos-dev', type: 'efficiency.todos', x: 0, y: 6, w: 4, h: 4, config: { title: '开发任务清单', todoFilter: 'all' } },
          { id: 'widget:memo-dev', type: 'efficiency.memo', x: 0, y: 10, w: 4, h: 4, config: { title: '技术备忘与草稿' } },
        ];
    return { items: items.map(i => clampWidgetItem(i, device)), ...basePins };
  }

  if (template === 'ai') {
    const items: WorkspaceWidgetItem[] = device === 'desktop'
      ? [
          { id: 'search', type: 'core.search', x: 3, y: 0, w: 6, h: 1 },
          { id: 'widget:metapi-usage', type: 'metapi.usage', x: 0, y: 2, w: 6, h: 4 },
          { id: 'widget:memo-ai', type: 'efficiency.memo', x: 6, y: 2, w: 6, h: 4, config: { title: 'Prompt 与模型笔记' } },
          { id: 'favorites', type: 'bookmarks.favorites', x: 0, y: 6, w: 12, h: 4 },
        ]
      : [
          { id: 'search', type: 'core.search', x: 0, y: 0, w: 4, h: 1 },
          { id: 'widget:metapi-usage', type: 'metapi.usage', x: 0, y: 2, w: 4, h: 4 },
          { id: 'widget:memo-ai', type: 'efficiency.memo', x: 0, y: 6, w: 4, h: 4, config: { title: 'Prompt 与模型笔记' } },
          { id: 'favorites', type: 'bookmarks.favorites', x: 0, y: 10, w: 4, h: 4 },
        ];
    return { items: items.map(i => clampWidgetItem(i, device)), ...basePins };
  }

  // Default 'daily' workspace: preserves familiar navigation + efficiency widgets
  const items: WorkspaceWidgetItem[] = [
    clampWidgetItem(
      {
        id: 'search',
        type: 'core.search',
        x: device === 'desktop' ? 3 : 0,
        y: 0,
        w: device === 'desktop' ? 6 : 4,
        h: 1,
      },
      device,
    ),
  ];

  let x = 0;
  let y = 2;
  const topWidgets: WorkspaceWidgetItem[] = [
    { id: 'clock', type: 'core.clock', x: 0, y: 2, w: device === 'desktop' ? 4 : 4, h: 3 },
    { id: 'calendar', type: 'core.calendar', x: 0, y: 2, w: device === 'desktop' ? 4 : 4, h: 3 },
    { id: 'weather', type: 'core.weather', x: 0, y: 2, w: device === 'desktop' ? 4 : 4, h: 3 },
    ...folderGroupIds.map(groupId => ({
      id: groupId === null ? 'ungrouped' : `folder:${groupId}`,
      type: 'bookmarks.folder' as const,
      x: 0,
      y: 2,
      w: device === 'desktop' ? 3 : 2,
      h: 3,
      config: { groupId },
    })),
  ];

  for (const raw of topWidgets) {
    if (x + raw.w > columns) {
      x = 0;
      y += 3;
    }
    items.push(clampWidgetItem({ ...raw, x, y }, device));
    x += raw.w;
  }

  const nextRowY = y + 3;
  if (device === 'desktop') {
    items.push(clampWidgetItem({ id: 'favorites', type: 'bookmarks.favorites', x: 0, y: nextRowY, w: 7, h: 5 }, device));
    items.push(clampWidgetItem({ id: 'todos', type: 'efficiency.todos', x: 7, y: nextRowY, w: 5, h: 5, config: { todoFilter: 'today' } }, device));
    items.push(clampWidgetItem({ id: 'memo', type: 'efficiency.memo', x: 0, y: nextRowY + 5, w: 12, h: 4 }, device));
  } else {
    items.push(clampWidgetItem({ id: 'favorites', type: 'bookmarks.favorites', x: 0, y: nextRowY, w: 4, h: 5 }, device));
    items.push(clampWidgetItem({ id: 'todos', type: 'efficiency.todos', x: 0, y: nextRowY + 5, w: 4, h: 4, config: { todoFilter: 'today' } }, device));
    items.push(clampWidgetItem({ id: 'memo', type: 'efficiency.memo', x: 0, y: nextRowY + 9, w: 4, h: 4 }, device));
  }

  return { items, ...basePins };
}

export function reconcileWorkspaceProfile(
  profile: WorkspaceLayoutProfile | null,
  template: WorkspaceTemplate,
  device: HomepageDevice,
  validGroupIds: Set<string>,
  hasUngrouped: boolean,
  pinnedIds: string[],
): WorkspaceLayoutProfile {
  const folderIdsForDefault = [
    ...validGroupIds,
    ...(hasUngrouped ? [null] : []),
  ];
  if (!profile) {
    return templateWorkspaceProfile(template, device, folderIdsForDefault, pinnedIds);
  }

  const filteredItems = profile.items
    .filter(item => {
      if (item.type !== 'bookmarks.folder') return true;
      const groupId = item.config?.groupId ?? null;
      if (groupId === null) return hasUngrouped;
      return validGroupIds.has(groupId);
    })
    .map(item => clampWidgetItem(item, device));

  const mergedOrder = mergePinnedOrder(profile.pinnedOrder, pinnedIds);
  const pinnedSet = new Set(mergedOrder);
  const pinnedSizes = Object.fromEntries(
    Object.entries(profile.pinnedSizes ?? {}).filter(([id]) => pinnedSet.has(id)),
  );

  const slotMap = new Map(
    profile.pinnedOrder.map((id, index) => [id, profile.pinnedSlots?.[index] ?? index]),
  );
  let last = Math.max(-1, ...slotMap.values());
  const used = new Set(slotMap.values());
  let free = 0;
  const rawSlots = mergedOrder.map(id => {
    const saved = slotMap.get(id);
    if (saved !== undefined) return saved;
    if (last < MAX_HOMEPAGE_PIN_SLOT) {
      used.add(++last);
      return last;
    }
    while (used.has(free)) free++;
    used.add(free);
    return free;
  });

  const sortedPins = mergedOrder
    .map((id, idx) => [id, rawSlots[idx]!] as const)
    .sort((a, b) => a[1] - b[1]);

  // Resolve any accidental overlaps while preserving user coordinates
  const settled: WorkspaceWidgetItem[] = [];
  for (const item of [...filteredItems].sort((a, b) => a.y - b.y || a.x - b.x || a.id.localeCompare(b.id))) {
    const copy = { ...item };
    let collisions = settled.filter(other => widgetsOverlap(copy, other));
    while (collisions.length > 0) {
      copy.y = Math.max(...collisions.map(other => other.y + other.h));
      collisions = settled.filter(other => widgetsOverlap(copy, other));
    }
    settled.push(copy);
  }
  const byId = new Map(settled.map(item => [item.id, item]));

  return {
    items: filteredItems.map(item => byId.get(item.id)!),
    pinnedOrder: sortedPins.map(([id]) => id),
    pinnedSlots: sortedPins.map(([, slot]) => slot),
    pinnedSizes,
  };
}
