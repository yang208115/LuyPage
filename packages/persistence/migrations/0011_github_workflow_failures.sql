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

-- Backfill pre-0011 active GitHub CI failures from existing service_snapshots before any
-- connection pause/edit can clear snapshots, extracting `/actions/runs/<id>` when present.
INSERT OR IGNORE INTO github_workflow_failures (
  owner_id,
  repo_full_name,
  branch,
  workflow_key,
  workflow_name,
  failed_run_id,
  failed_at,
  html_url,
  updated_at
)
SELECT
  cand.owner_id,
  cand.repo_full_name,
  cand.branch,
  CASE
    WHEN cand.failed_run_id IS NOT NULL THEN 'legacy:run:' || CAST(cand.failed_run_id AS TEXT)
    ELSE 'legacy:unmapped:' || cand.workflow_name
  END AS workflow_key,
  cand.workflow_name,
  cand.failed_run_id,
  NULL AS failed_at,
  cand.html_url,
  cand.updated_at
FROM (
  SELECT
    s.owner_id AS owner_id,
    trim(CAST(json_extract(r.value, '$.fullName') AS TEXT)) AS repo_full_name,
    COALESCE(NULLIF(trim(CAST(json_extract(r.value, '$.defaultBranch') AS TEXT)), ''), 'main') AS branch,
    COALESCE(NULLIF(trim(CAST(json_extract(r.value, '$.ciWorkflowName') AS TEXT)), ''), 'CI') AS workflow_name,
    CASE
      WHEN typeof(json_extract(r.value, '$.ciUrl')) = 'text'
        AND instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') > 0
        AND substr(
          json_extract(r.value, '$.ciUrl'),
          instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') + 14
        ) GLOB '[1-9]*'
      THEN CAST(
        substr(
          json_extract(r.value, '$.ciUrl'),
          instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') + 14
        ) AS INTEGER
      )
      ELSE NULL
    END AS failed_run_id,
    CASE
      WHEN typeof(json_extract(r.value, '$.ciUrl')) = 'text'
        AND length(trim(json_extract(r.value, '$.ciUrl'))) > 0
      THEN trim(json_extract(r.value, '$.ciUrl'))
      ELSE NULL
    END AS html_url,
    s.fetched_at AS updated_at
  FROM service_snapshots s,
    json_each(
      CASE
        WHEN s.provider = 'github'
          AND json_valid(s.payload_json)
          AND json_type(s.payload_json, '$.repos') = 'array'
        THEN s.payload_json
        ELSE '{"repos":[]}'
      END,
      '$.repos'
    ) AS r
  WHERE s.provider = 'github'
    AND json_extract(r.value, '$.ciStatus') = 'failure'
    AND typeof(json_extract(r.value, '$.fullName')) = 'text'
    AND length(trim(json_extract(r.value, '$.fullName'))) > 0
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = s.owner_id)
) AS cand
WHERE NOT EXISTS (
    SELECT 1 FROM github_workflow_failures g
    WHERE g.owner_id = cand.owner_id
      AND g.repo_full_name = cand.repo_full_name
  )
  AND NOT EXISTS (
    SELECT 1 FROM inbox_items i
    WHERE i.owner_id = cand.owner_id
      AND i.source = 'github'
      AND i.dedup_key = 'github:ci_failed:' || cand.repo_full_name
      AND i.severity = 'resolved'
  );

-- Also backfill any active unresolved `github:ci_failed:<repo>` inbox alerts whose snapshot
-- was already absent prior to migration (e.g. a connection paused on 0010 before upgrading).
INSERT OR IGNORE INTO github_workflow_failures (
  owner_id,
  repo_full_name,
  branch,
  workflow_key,
  workflow_name,
  failed_run_id,
  failed_at,
  html_url,
  updated_at
)
SELECT
  owner_id,
  repo_full_name,
  branch,
  CASE
    WHEN failed_run_id IS NOT NULL THEN 'legacy:run:' || CAST(failed_run_id AS TEXT)
    ELSE 'legacy:unmapped:' || workflow_name
  END AS workflow_key,
  workflow_name,
  failed_run_id,
  NULL AS failed_at,
  html_url,
  updated_at
FROM (
  SELECT
    i.owner_id AS owner_id,
    trim(substr(i.dedup_key, 18)) AS repo_full_name,
    CASE
      WHEN instr(i.summary, '默认分支 ') = 1 AND instr(i.summary, ' 工作流 ') > 6
      THEN COALESCE(NULLIF(trim(substr(i.summary, 6, instr(i.summary, ' 工作流 ') - 6)), ''), 'main')
      ELSE 'main'
    END AS branch,
    CASE
      WHEN instr(i.summary, ' 工作流 ') > 0
        AND instr(i.summary, ' 最近一次') > instr(i.summary, ' 工作流 ') + 5
      THEN COALESCE(
        NULLIF(
          trim(
            substr(
              i.summary,
              instr(i.summary, ' 工作流 ') + 5,
              instr(i.summary, ' 最近一次') - (instr(i.summary, ' 工作流 ') + 5)
            )
          ),
          ''
        ),
        'CI'
      )
      ELSE 'CI'
    END AS workflow_name,
    CASE
      WHEN i.target_url IS NOT NULL
        AND instr(i.target_url, '/actions/runs/') > 0
        AND substr(i.target_url, instr(i.target_url, '/actions/runs/') + 14) GLOB '[1-9]*'
      THEN CAST(substr(i.target_url, instr(i.target_url, '/actions/runs/') + 14) AS INTEGER)
      ELSE NULL
    END AS failed_run_id,
    i.target_url AS html_url,
    i.last_seen_at AS updated_at
  FROM inbox_items i
  WHERE i.source = 'github'
    AND i.dedup_key LIKE 'github:ci_failed:%'
    AND i.severity != 'resolved'
    AND length(trim(substr(i.dedup_key, 18))) > 0
    AND EXISTS (SELECT 1 FROM users u WHERE u.id = i.owner_id)
    AND NOT EXISTS (
      SELECT 1 FROM github_workflow_failures g
      WHERE g.owner_id = i.owner_id
        AND g.repo_full_name = trim(substr(i.dedup_key, 18))
    )
);
