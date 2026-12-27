import { describe, expect, it } from 'vitest';
import { DEFAULT_HOMEPAGE_PREFERENCES, type HomepageLayout } from '@luypage/contracts';
import {
  addWorkspaceWidget,
  placeWorkspaceWidget,
  reconcileWorkspaceProfile,
  removeWorkspaceWidget,
  templateWorkspaceProfile,
  upgradeV1LayoutToV2,
  widgetsOverlap,
} from '@luypage/domain';

describe('V2 workspace layout domain engine', () => {
  it('upgrades V1 homepage layout preserving coordinates, folders, hidden widgets, and pin slots/sizes', () => {
    const v1: HomepageLayout = {
      version: 1,
      desktop: {
        items: [
          { id: 'search', x: 3, y: 0, w: 6, h: 1 },
          { id: 'clock', x: 0, y: 2, w: 5, h: 3 },
          { id: 'weather', x: 5, y: 2, w: 3, h: 3 },
          { id: 'folder:ops_grp', x: 8, y: 2, w: 3, h: 3 },
          { id: 'favorites', x: 0, y: 6, w: 12, h: 5 },
        ],
        pinnedOrder: ['bm1', 'bm2'],
        pinnedSlots: [0, 4],
        pinnedSizes: { bm1: 88 },
      },
      mobile: null,
    };

    const upgraded = upgradeV1LayoutToV2(v1, {
      ...DEFAULT_HOMEPAGE_PREFERENCES,
      showWeather: false,
    });

    expect(upgraded.version).toBe(2);
    expect(upgraded.mobile).toBeNull();
    expect(upgraded.desktop?.items.map(i => ({ id: i.id, type: i.type, config: i.config }))).toEqual([
      { id: 'search', type: 'core.search', config: undefined },
      { id: 'clock', type: 'core.clock', config: undefined },
      { id: 'folder:ops_grp', type: 'bookmarks.folder', config: { groupId: 'ops_grp' } },
      { id: 'favorites', type: 'bookmarks.favorites', config: undefined },
    ]);
    expect(upgraded.desktop?.pinnedSlots).toEqual([0, 4]);
    expect(upgraded.desktop?.pinnedSizes).toEqual({ bm1: 88 });
  });

  it('supports multi-instance widgets while preventing duplicate singletons and overlaps', () => {
    let profile = templateWorkspaceProfile('blank', 'desktop', [], []);
    expect(profile.items).toHaveLength(1);

    // Duplicate singleton is ignored
    profile = addWorkspaceWidget(profile, 'core.search', 'desktop');
    expect(profile.items).toHaveLength(1);

    // Multi-instance todos widgets can be added multiple times with distinct configs
    profile = addWorkspaceWidget(profile, 'efficiency.todos', 'desktop', {
      config: { title: '今日紧急', todoFilter: 'today' },
    });
    profile = addWorkspaceWidget(profile, 'efficiency.todos', 'desktop', {
      config: { title: '运维积压', todoFilter: 'high' },
    });
    expect(profile.items.filter(i => i.type === 'efficiency.todos')).toHaveLength(2);

    // Verify no widgets overlap
    for (let i = 0; i < profile.items.length; i++) {
      for (let j = i + 1; j < profile.items.length; j++) {
        expect(widgetsOverlap(profile.items[i]!, profile.items[j]!)).toBe(false);
      }
    }

    // Moving one widget onto another pushes the collided widget downward cleanly
    const [firstTodo, secondTodo] = profile.items.filter(i => i.type === 'efficiency.todos');
    const moved = placeWorkspaceWidget(
      profile,
      { ...secondTodo!, x: firstTodo!.x, y: firstTodo!.y },
      'desktop',
    );
    for (let i = 0; i < moved.items.length; i++) {
      for (let j = i + 1; j < moved.items.length; j++) {
        expect(widgetsOverlap(moved.items[i]!, moved.items[j]!)).toBe(false);
      }
    }

    // Removing an instance leaves the sibling instance intact
    const afterRemove = removeWorkspaceWidget(moved, firstTodo!.id);
    expect(afterRemove.items.some(i => i.id === firstTodo!.id)).toBe(false);
    expect(afterRemove.items.some(i => i.id === secondTodo!.id)).toBe(true);
  });

  it('reconciles deleted folder widgets and builds non-overlapping templates for ops, dev, ai, and daily', () => {
    for (const tpl of ['daily', 'ops', 'dev', 'ai', 'blank'] as const) {
      for (const device of ['desktop', 'mobile'] as const) {
        const built = templateWorkspaceProfile(tpl, device, ['g1', null], ['p1', 'p2']);
        for (let i = 0; i < built.items.length; i++) {
          for (let j = i + 1; j < built.items.length; j++) {
            expect(widgetsOverlap(built.items[i]!, built.items[j]!)).toBe(false);
          }
        }
      }
    }

    const withFolders = templateWorkspaceProfile('daily', 'desktop', ['keep_grp', 'gone_grp', null], ['p1']);
    const reconciled = reconcileWorkspaceProfile(
      withFolders,
      'daily',
      'desktop',
      new Set(['keep_grp']),
      false,
      ['p1', 'p2'],
    );
    expect(reconciled.items.some(i => i.id === 'folder:keep_grp')).toBe(true);
    expect(reconciled.items.some(i => i.id === 'folder:gone_grp')).toBe(false);
    expect(reconciled.items.some(i => i.id === 'ungrouped')).toBe(false);
    expect(reconciled.pinnedOrder).toEqual(['p1', 'p2']);
  });
});
