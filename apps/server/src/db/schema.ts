import type { DatabaseSync } from 'node:sqlite';

export function initializeSchema(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id TEXT PRIMARY KEY,
      phone TEXT UNIQUE,
      email TEXT UNIQUE,
      password_hash TEXT NOT NULL,
      nickname TEXT NOT NULL,
      avatar_color TEXT NOT NULL,
      bio TEXT NOT NULL DEFAULT '',
      privacy_settings_json TEXT NOT NULL,
      privacy_revision INTEGER NOT NULL DEFAULT 0,
      privacy_revisions_json TEXT NOT NULL DEFAULT '{}',
      schedule_json TEXT NOT NULL DEFAULT '[]',
      preferences_json TEXT NOT NULL DEFAULT '[]',
      recaps_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS friend_requests (
      id TEXT PRIMARY KEY,
      from_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      to_user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      greeting TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'pending',
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_friend_requests_pair
      ON friend_requests(from_user_id, to_user_id, status);

    CREATE TABLE IF NOT EXISTS friendships (
      id TEXT PRIMARY KEY,
      user_a_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      user_b_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      UNIQUE(user_a_id, user_b_id)
    );

    CREATE TABLE IF NOT EXISTS activities (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      category TEXT NOT NULL,
      date_label TEXT NOT NULL,
      city TEXT NOT NULL,
      budget_cap REAL NOT NULL,
      invite_code TEXT NOT NULL UNIQUE,
      owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      active_branch TEXT NOT NULL DEFAULT 'main',
      active_commit_id TEXT,
      latest_main_commit_id TEXT,
      event_seq INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS activity_members (
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      role TEXT NOT NULL DEFAULT 'member',
      confirmed INTEGER NOT NULL DEFAULT 0,
      constraints_json TEXT,
      joined_at TEXT NOT NULL,
      PRIMARY KEY (activity_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS plan_commits (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      version_label TEXT NOT NULL,
      short_hash TEXT NOT NULL,
      parent_id TEXT,
      branch_name TEXT NOT NULL,
      author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      author_name TEXT NOT NULL,
      message TEXT NOT NULL,
      diff_json TEXT NOT NULL,
      snapshot_json TEXT NOT NULL,
      provenance_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_plan_commits_activity_branch
      ON plan_commits(activity_id, branch_name, created_at);

    CREATE TABLE IF NOT EXISTS pending_proposals (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      summary TEXT NOT NULL,
      proposed_patch_json TEXT NOT NULL,
      target_branch TEXT,
      base_commit_id TEXT,
      approver_ids_json TEXT NOT NULL DEFAULT '[]',
      rejected_ids_json TEXT NOT NULL DEFAULT '[]',
      required_member_ids_json TEXT NOT NULL DEFAULT '[]',
      status TEXT NOT NULL DEFAULT 'pending',
      merged_commit_id TEXT,
      created_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS ai_messages (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      role TEXT NOT NULL,
      content TEXT NOT NULL,
      trace_json TEXT,
      provenance_json TEXT,
      proposed_snapshot_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_messages (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      sender_name TEXT NOT NULL,
      sender_avatar_color TEXT NOT NULL,
      kind TEXT NOT NULL DEFAULT 'user',
      content TEXT NOT NULL,
      metadata_json TEXT,
      created_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_group_messages_activity
      ON group_messages(activity_id, created_at);

    CREATE TABLE IF NOT EXISTS group_intakes (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      status TEXT NOT NULL DEFAULT 'active',
      questions_json TEXT NOT NULL,
      required_member_ids_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS group_answers (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      intake_id TEXT NOT NULL REFERENCES group_intakes(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      question_key TEXT NOT NULL,
      dimension TEXT NOT NULL,
      selected_options_json TEXT NOT NULL,
      custom_text TEXT NOT NULL DEFAULT '',
      locked INTEGER NOT NULL DEFAULT 1,
      answered_at TEXT NOT NULL,
      UNIQUE(intake_id, user_id, question_key)
    );

    CREATE TABLE IF NOT EXISTS conflicts (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      dimension TEXT NOT NULL,
      title TEXT NOT NULL,
      severity TEXT NOT NULL,
      member_positions_json TEXT NOT NULL,
      resolution_note TEXT NOT NULL,
      vote_group_id TEXT,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vote_groups (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      conflict_id TEXT REFERENCES conflicts(id) ON DELETE SET NULL,
      title TEXT NOT NULL,
      options_json TEXT NOT NULL,
      created_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS vote_ballots (
      id TEXT PRIMARY KEY,
      vote_group_id TEXT NOT NULL REFERENCES vote_groups(id) ON DELETE CASCADE,
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      option_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      UNIQUE(vote_group_id, user_id)
    );

    CREATE TABLE IF NOT EXISTS todos (
      id TEXT PRIMARY KEY,
      activity_id TEXT NOT NULL REFERENCES activities(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      detail TEXT NOT NULL DEFAULT '',
      due_label TEXT NOT NULL,
      due_at_iso TEXT,
      remind_offset TEXT NOT NULL DEFAULT '提前30分钟',
      assignee_name TEXT NOT NULL,
      is_soon INTEGER NOT NULL DEFAULT 0,
      done INTEGER NOT NULL DEFAULT 0,
      snooze_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_todos_activity
      ON todos(activity_id, done, created_at);
  `);

  const userColumns = db.prepare('PRAGMA table_info(users)').all();
  if (!userColumns.some((column) => column.name === 'privacy_revision')) {
    db.exec('ALTER TABLE users ADD COLUMN privacy_revision INTEGER NOT NULL DEFAULT 0');
  }
  if (!userColumns.some((column) => column.name === 'privacy_revisions_json')) {
    db.exec("ALTER TABLE users ADD COLUMN privacy_revisions_json TEXT NOT NULL DEFAULT '{}'");
  }

  // A legacy proposal's original branch cannot be inferred from today's active pointer.
  const columns = db.prepare('PRAGMA table_info(pending_proposals)').all();
  if (!columns.some((column) => column.name === 'target_branch')) {
    db.exec('ALTER TABLE pending_proposals ADD COLUMN target_branch TEXT');
  }
  if (!columns.some((column) => column.name === 'base_commit_id')) {
    db.exec('ALTER TABLE pending_proposals ADD COLUMN base_commit_id TEXT');
  }
}
