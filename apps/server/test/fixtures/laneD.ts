import assert from 'node:assert/strict';
import type { Activity } from '@agree-then-go/domain';
import type { TestServerHarness } from './serverFixtures';

export const activitiesPath = '/api/v1/activities';

export async function registerPair(server: TestServerHarness) {
  const register = (account: string) =>
    server.registerUser({ account: account + '@example.test', password: 'test-pass-852', nickname: account });
  return { owner: await register('testowner'), peer: await register('testpeer') };
}

export async function createActivity(server: TestServerHarness, token: string, budgetCap = 200) {
  const { payload } = await server.requestJson<{ activity: Activity }>('POST', activitiesPath, {
    token,
    body: { title: '周末出行', category: 'outing', dateLabel: '周日', city: '杭州', budgetCap },
  });
  assert.ok(payload.ok);
  return payload.data.activity;
}

/** Append test history without rewriting any existing snapshot. */
export function appendVersion(server: TestServerHarness, activity: Activity, raw?: string) {
  const db = server.built.ctx.db;
  const id = 'next-' + activity.id;
  db.prepare(`INSERT INTO plan_commits
    (id, activity_id, version_label, short_hash, parent_id, branch_name, author_id, author_name,
     message, diff_json, snapshot_json, provenance_json, created_at)
    SELECT ?, activity_id, 'v2', 'c0ffee', id, branch_name, author_id, author_name, message,
      diff_json, COALESCE(?, json_set(snapshot_json, '$.budgetLines',
        json('[{"category":"food","label":"午餐","amount":48}]'))), provenance_json, created_at
    FROM plan_commits WHERE id = ?`).run(id, raw ?? null, activity.activeCommitId);
  db.prepare('UPDATE activities SET active_commit_id = ?, latest_main_commit_id = ? WHERE id = ?')
    .run(id, id, activity.id);
  return id;
}
