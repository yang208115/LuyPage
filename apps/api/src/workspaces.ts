import type { Hono } from 'hono';
import {
  createWorkspaceSchema,
  idSchema,
  reorderWorkspacesSchema,
  saveWorkspaceLayoutSchema,
  updateWorkspaceSchema,
  versionInputSchema,
} from '@luypage/contracts';
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspaceBootstrap,
  listWorkspaces,
  reorderWorkspaces,
  saveWorkspaceLayout,
  searchGlobalWorkspace,
  updateWorkspace,
} from '@luypage/persistence';
import type { AppEnv } from './context';

export function registerWorkspaceRoutes(app: Hono<AppEnv>): void {
  app.get('/api/workspaces', async c =>
    c.json(await listWorkspaces(c.env.DB, c.get('ownerId'))),
  );

  app.get('/api/workspaces/bootstrap', async c => {
    const workspace = c.req.query('workspace');
    const today = c.req.query('today');
    return c.json(await getWorkspaceBootstrap(c.env.DB, c.get('ownerId'), workspace, today));
  });

  app.post('/api/workspaces', async c =>
    c.json(
      await createWorkspace(c.env.DB, c.get('ownerId'), createWorkspaceSchema.parse(await c.req.json())),
      201,
    ),
  );

  app.post('/api/workspaces/reorder', async c =>
    c.json(
      await reorderWorkspaces(
        c.env.DB,
        c.get('ownerId'),
        reorderWorkspacesSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.patch('/api/workspaces/:id', async c =>
    c.json(
      await updateWorkspace(
        c.env.DB,
        c.get('ownerId'),
        idSchema.parse(c.req.param('id')),
        updateWorkspaceSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.put('/api/workspaces/:id/layout', async c =>
    c.json(
      await saveWorkspaceLayout(
        c.env.DB,
        c.get('ownerId'),
        idSchema.parse(c.req.param('id')),
        saveWorkspaceLayoutSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.delete('/api/workspaces/:id', async c =>
    c.json(
      await deleteWorkspace(
        c.env.DB,
        c.get('ownerId'),
        idSchema.parse(c.req.param('id')),
        versionInputSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.get('/api/search', async c => {
    const q = (c.req.query('q') ?? '').slice(0, 500);
    return c.json(await searchGlobalWorkspace(c.env.DB, c.get('ownerId'), q));
  });
}
