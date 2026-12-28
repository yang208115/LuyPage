import { useEffect, useRef, useState, type RefObject } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type {
  HomepageDevice,
  MutationResult,
  SaveWorkspaceLayoutInput,
  WidgetType,
  WorkspaceBootstrap,
  WorkspaceLayout,
  WorkspaceLayoutProfile,
  WorkspaceWidgetConfig,
} from '@luypage/contracts';
import {
  addWorkspaceWidget,
  reconcileWorkspaceProfile,
  removeWorkspaceWidget,
  templateWorkspaceProfile,
} from '@luypage/domain';
import { ApiError } from './api';
import { localTodayIso } from './data';
import { useSession } from './session';
import { useBeforeUnload } from './ui';

const fingerprint = (profile: WorkspaceLayoutProfile) => JSON.stringify(profile);

function extractFolderContext(data: WorkspaceBootstrap) {
  const validGroups = new Set<string>();
  let hasUngrouped = false;
  for (const folder of data.folders) {
    if (folder.id === null) {
      if (folder.count > 0) hasUngrouped = true;
    } else {
      validGroups.add(folder.id);
    }
  }
  return { validGroups, hasUngrouped };
}

function profileOf(data: WorkspaceBootstrap, device: HomepageDevice): WorkspaceLayoutProfile {
  const { validGroups, hasUngrouped } = extractFolderContext(data);
  return reconcileWorkspaceProfile(
    data.activeWorkspace.layout[device] ?? null,
    data.activeWorkspace.template,
    device,
    validGroups,
    hasUngrouped,
    data.pinnedIds,
  );
}

interface EditingState {
  workspaceId: string;
  workspaceSlug: string;
  device: HomepageDevice;
  profile: WorkspaceLayoutProfile;
  revision: number;
  saved: string;
  history: WorkspaceLayoutProfile[];
}

export function useWorkspaceLayout(
  data: WorkspaceBootstrap | undefined,
  guard: RefObject<() => boolean>,
  modalBlocked: boolean,
) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const [device, setDevice] = useState<HomepageDevice>(() =>
    window.matchMedia('(max-width: 760px)').matches ? 'mobile' : 'desktop',
  );
  const [editing, setEditing] = useState<EditingState | null>(null);
  const current = useRef(editing);
  current.current = editing;
  const [saving, setSaving] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState<Error | null>(null);
  const [retry, setRetry] = useState(0);
  const attempt = useRef<SaveWorkspaceLayoutInput | null>(null);
  const alive = useRef(true);

  const dirty = !!editing && fingerprint(editing.profile) !== editing.saved;
  useBeforeUnload(dirty || saving || !!attempt.current);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 760px)');
    const update = () => setDevice(media.matches ? 'mobile' : 'desktop');
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  // Exit edit mode cleanly if user navigated to another workspace
  useEffect(() => {
    if (editing && data && data.activeWorkspace.id !== editing.workspaceId && !dirty && !saving) {
      attempt.current = null;
      setError(null);
      setEditing(null);
    }
  }, [data, editing, dirty, saving]);

  function begin(nextDevice = device, latest = data) {
    if (!latest) return;
    const profile = profileOf(latest, nextDevice);
    attempt.current = null;
    setError(null);
    setEditing({
      workspaceId: latest.activeWorkspace.id,
      workspaceSlug: latest.activeWorkspace.slug,
      device: nextDevice,
      profile,
      revision: latest.revision,
      saved: fingerprint(profile),
      history: [],
    });
  }

  function leave() {
    if (inFlight.current) return false;
    const state = current.current;
    if (
      state &&
      (fingerprint(state.profile) !== state.saved || attempt.current) &&
      !window.confirm('当前工作空间布局尚未保存，离开将放弃未保存的调整，是否继续？')
    ) {
      return false;
    }
    attempt.current = null;
    setError(null);
    setEditing(null);
    return true;
  }

  useEffect(() => {
    if (modalBlocked || !editing) return;
    guard.current = leave;
    return () => {
      if (guard.current === leave) guard.current = () => true;
    };
  });

  useEffect(() => {
    if (editing && device !== editing.device && !dirty && !saving && !error) {
      begin(device);
    }
  }, [device, editing, dirty, saving, error]);

  useEffect(() => {
    if (!editing || (!dirty && !attempt.current) || saving || error) return;
    const timer = window.setTimeout(() => {
      void save();
    }, 300);
    return () => window.clearTimeout(timer);
  }, [editing, dirty, saving, error, retry]);

  async function save() {
    const state = current.current;
    if (!state || inFlight.current) return;
    const input =
      attempt.current ?? {
        operationId: crypto.randomUUID(),
        baseRevision: state.revision,
        device: state.device,
        profile: structuredClone(state.profile),
      };
    attempt.current = input;
    inFlight.current = true;
    setSaving(true);
    try {
      const result = await send<MutationResult<WorkspaceLayout>>(
        `/api/workspaces/${state.workspaceId}/layout`,
        {
          method: 'PUT',
          body: JSON.stringify(input),
        },
      );
      if (!alive.current) return;
      attempt.current = null;
      client.setQueriesData<WorkspaceBootstrap>(
        { queryKey: ['private', session.user.id, 'workspace-bootstrap'] },
        previous => {
          if (!previous) return previous;
          const nextWorkspaces = previous.workspaces.map(ws =>
            ws.id === state.workspaceId ? { ...ws, version: ws.version + 1 } : ws,
          );
          return previous.activeWorkspace.id === state.workspaceId
            ? {
                ...previous,
                revision: result.revision,
                workspaces: nextWorkspaces,
                activeWorkspace: {
                  ...previous.activeWorkspace,
                  layout: result.data,
                  version: previous.activeWorkspace.version + 1,
                },
              }
            : {
                ...previous,
                revision: result.revision,
                workspaces: nextWorkspaces,
              };
        },
      );
      setEditing(previous =>
        previous && {
          ...previous,
          revision: result.revision,
          saved: fingerprint(input.profile),
        },
      );
      void client.invalidateQueries({ queryKey: ['private', session.user.id, 'bookmarks'] });
    } catch (cause) {
      if (alive.current) {
        setError(cause instanceof Error ? cause : new Error('工作空间布局保存失败。'));
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const blocked = !!editing && device !== editing.device;

  function change(profile: WorkspaceLayoutProfile) {
    if (blocked || error) return;
    setEditing(previous =>
      !previous || fingerprint(profile) === fingerprint(previous.profile)
        ? previous
        : {
            ...previous,
            profile,
            history: [...previous.history.slice(-19), previous.profile],
          },
    );
  }

  function addWidget(type: WidgetType, config?: WorkspaceWidgetConfig) {
    const state = current.current;
    if (!state || blocked || error) return;
    const id =
      type === 'bookmarks.folder'
        ? config?.groupId === null || config?.groupId === undefined
          ? 'ungrouped'
          : `folder:${config.groupId}`
        : undefined;
    // Prevent duplicate folder widget for the exact same folder
    if (id && state.profile.items.some(item => item.id === id)) {
      return;
    }
    const next = addWorkspaceWidget(state.profile, type, state.device, { id, config });
    change(next);
  }

  function removeWidget(instanceId: string) {
    const state = current.current;
    if (!state || blocked || error) return;
    change(removeWorkspaceWidget(state.profile, instanceId));
  }

  async function updateWidgetConfig(
    instanceId: string,
    patch: Partial<WorkspaceWidgetConfig>,
  ): Promise<void> {
    const state = current.current;
    if (state) {
      if (blocked || error) return;
      const nextItems = state.profile.items.map(item =>
        item.id === instanceId
          ? {
              ...item,
              config: {
                ...(item.config ?? {}),
                ...patch,
              },
            }
          : item,
      );
      change({ ...state.profile, items: nextItems });
      return;
    }
    if (!data || inFlight.current) return;
    const baseProfile = profileOf(data, device);
    const updatedProfile: WorkspaceLayoutProfile = {
      ...baseProfile,
      items: baseProfile.items.map(item =>
        item.id === instanceId
          ? {
              ...item,
              config: {
                ...(item.config ?? {}),
                ...patch,
              },
            }
          : item,
      ),
    };
    const result = await send<MutationResult<WorkspaceLayout>>(
      `/api/workspaces/${data.activeWorkspace.id}/layout`,
      {
        method: 'PUT',
        body: JSON.stringify({
          operationId: crypto.randomUUID(),
          baseRevision: data.revision,
          device,
          profile: updatedProfile,
        } satisfies SaveWorkspaceLayoutInput),
      },
    );
    client.setQueriesData<WorkspaceBootstrap>(
      { queryKey: ['private', session.user.id, 'workspace-bootstrap'] },
      previous => {
        if (!previous) return previous;
        const nextWorkspaces = previous.workspaces.map(ws =>
          ws.id === data.activeWorkspace.id ? { ...ws, version: ws.version + 1 } : ws,
        );
        return previous.activeWorkspace.id === data.activeWorkspace.id
          ? {
              ...previous,
              revision: result.revision,
              workspaces: nextWorkspaces,
              activeWorkspace: {
                ...previous.activeWorkspace,
                layout: result.data,
                version: previous.activeWorkspace.version + 1,
              },
            }
          : {
              ...previous,
              revision: result.revision,
              workspaces: nextWorkspaces,
            };
      },
    );
  }

  async function resolveConflict(keep: boolean) {
    if (inFlight.current) return;
    const state = current.current;
    if (!state) return;
    inFlight.current = true;
    setSaving(true);
    try {
      const params = new URLSearchParams({
        workspace: state.workspaceSlug,
        today: localTodayIso(),
      });
      const latest = await send<WorkspaceBootstrap>(`/api/workspaces/bootstrap?${params}`);
      if (!alive.current) return;
      const saved = profileOf(latest, state.device);
      const { validGroups, hasUngrouped } = extractFolderContext(latest);
      const profile = keep
        ? reconcileWorkspaceProfile(
            state.profile,
            latest.activeWorkspace.template,
            state.device,
            validGroups,
            hasUngrouped,
            latest.pinnedIds,
          )
        : saved;
      client.setQueryData(
        ['private', session.user.id, 'workspace-bootstrap', state.workspaceSlug],
        latest,
      );
      attempt.current = null;
      setError(null);
      setEditing({
        ...state,
        profile,
        revision: latest.revision,
        saved: fingerprint(saved),
        history: [],
      });
    } catch (cause) {
      if (alive.current) {
        setError(cause instanceof Error ? cause : new Error('无法读取最新工作空间布局。'));
      }
    } finally {
      inFlight.current = false;
      if (alive.current) setSaving(false);
    }
  }

  const profile =
    editing && (!data || editing.workspaceId === data.activeWorkspace.id)
      ? editing.profile
      : data
        ? profileOf(data, device)
        : templateWorkspaceProfile('daily', device, [], []);

  return {
    editing: !!editing,
    device: editing?.device ?? device,
    profile,
    saving,
    dirty,
    error,
    blocked,
    conflict: error instanceof ApiError && error.status === 409,
    begin: () => begin(),
    finish: leave,
    change,
    addWidget,
    removeWidget,
    updateWidgetConfig,
    retry: () => {
      setError(null);
      setRetry(value => value + 1);
    },
    resolveConflict,
    canUndo: !!editing?.history.length && !error && !blocked,
    undo: () =>
      setEditing(previous =>
        !previous?.history.length
          ? previous
          : {
              ...previous,
              profile: previous.history.at(-1)!,
              history: previous.history.slice(0, -1),
            },
      ),
    reset: () => {
      if (
        data &&
        window.confirm(`恢复「${data.activeWorkspace.name}」在当前设备的默认布局？收藏和壁纸不会改变。`)
      ) {
        const folderIds = data.folders
          .filter(f => f.id !== null || f.count > 0)
          .map(f => f.id);
        change(
          templateWorkspaceProfile(
            data.activeWorkspace.template,
            editing?.device ?? device,
            folderIds,
            data.pinnedIds,
          ),
        );
      }
    },
  };
}
