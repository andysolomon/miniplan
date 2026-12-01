import * as Effect from "effect/Effect"
import { SqlClient } from "effect/sql"

/**
 * Upstream's schema (`postplan@0.0.6`, `src/db.js`) in its final shape: the
 * `CREATE TABLE` statements with every later `ALTER TABLE ... ADD COLUMN`
 * folded in. Column names, types and defaults match upstream so its queries
 * port unchanged.
 *
 * One statement per query: the extended protocol runs a single command.
 */
const statements = [
  `CREATE TABLE accounts (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    flags TEXT[] NOT NULL DEFAULT '{}',
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE api_keys (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ
  )`,
  `CREATE TABLE drafts (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    title TEXT NOT NULL,
    description TEXT,
    current_version_id TEXT,
    repo_org TEXT,
    repo_name TEXT,
    repo_host TEXT,
    slug TEXT,
    favorited_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    deleted_at TIMESTAMPTZ,
    disabled_at TIMESTAMPTZ,
    disabled_reason TEXT
  )`,
  `CREATE TABLE draft_versions (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES drafts(id),
    version_number INTEGER NOT NULL,
    object_key TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    page_count INTEGER NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    created_by_api_key_id TEXT NOT NULL REFERENCES api_keys(id),
    source_ip TEXT,
    user_agent TEXT,
    cli_version TEXT,
    git_branch TEXT,
    git_commit_sha TEXT,
    git_commit_subject TEXT,
    git_dirty BOOLEAN,
    original_filename TEXT,
    request_id TEXT,
    has_inline_script BOOLEAN,
    external_image_hosts JSONB,
    ci_run_url TEXT,
    ci_actor TEXT,
    UNIQUE (draft_id, version_number)
  )`,
  `CREATE TABLE upload_events (
    id TEXT PRIMARY KEY,
    draft_id TEXT NOT NULL REFERENCES drafts(id),
    draft_version_id TEXT REFERENCES draft_versions(id),
    api_key_id TEXT NOT NULL REFERENCES api_keys(id),
    event_type TEXT NOT NULL,
    source_ip TEXT,
    user_agent TEXT,
    metadata_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
  )`,
  `CREATE TABLE identities (
    id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL REFERENCES accounts(id),
    provider TEXT NOT NULL,
    subject TEXT NOT NULL,
    email TEXT,
    email_verified BOOLEAN,
    display_name TEXT,
    picture_url TEXT,
    pii_subject TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
    last_login_at TIMESTAMPTZ,
    UNIQUE (provider, subject)
  )`,
  // Pages of a multi-page Version other than index.html, which stays on
  // draft_versions.object_key so single-page Versions need no rows here.
  `CREATE TABLE draft_pages (
    draft_version_id TEXT NOT NULL REFERENCES draft_versions(id),
    path TEXT NOT NULL,
    object_key TEXT NOT NULL,
    content_hash TEXT NOT NULL,
    file_size INTEGER NOT NULL,
    title TEXT,
    has_inline_script BOOLEAN NOT NULL,
    PRIMARY KEY (draft_version_id, path)
  )`,
  `CREATE INDEX draft_versions_draft_id_idx ON draft_versions(draft_id)`,
  `CREATE INDEX upload_events_draft_id_idx ON upload_events(draft_id)`,
  `CREATE INDEX drafts_account_id_idx ON drafts(account_id)`,
  `CREATE UNIQUE INDEX drafts_slug_idx ON drafts(slug)`
]

export default Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (const statement of statements) {
    yield* sql.unsafe(statement)
  }
})
