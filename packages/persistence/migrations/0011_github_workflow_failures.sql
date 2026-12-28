-- Persist per-(repo, branch, workflow_key) unrecovered GitHub Actions failures independently
-- of invalidatable service_snapshots so multi-workflow repositories, same-name distinct-ID workflows,
-- in-progress reruns, and connection pause/resume cycles never falsely clear CI alerts.

CREATE TABLE github_workflow_failures (
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  repo_full_name TEXT NOT NULL,
  branch TEXT NOT NULL,
  workflow_key TEXT NOT NULL,
  workflow_name TEXT NOT NULL,
  failed_run_id INTEGER,
  failed_at TEXT,
  html_url TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (owner_id, repo_full_name, branch, workflow_key)
);

CREATE INDEX github_workflow_failures_repo
  ON github_workflow_failures(owner_id, repo_full_name, branch);
