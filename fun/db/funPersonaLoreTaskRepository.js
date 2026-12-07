import { createHash } from 'node:crypto';
import { getDb } from '../../db/context.js';

const tasks = 'analytics.fun_persona_lore_tasks';
const facts = 'analytics.fun_group_memories';
const factColumns = 'id, kind, summary, subjects_json, keywords_json, created_at';

function keywordsOf(fact) {
  try {
    const keywords = JSON.parse(fact.keywords_json);
    return Array.isArray(keywords) ? keywords.filter((keyword) => typeof keyword === 'string') : [];
  } catch {
    return [];
  }
}

function factVersion(fact) {
  const content = [fact.created_at, fact.kind, fact.summary, fact.subjects_json, fact.keywords_json];
  return createHash('sha256').update(JSON.stringify(content)).digest('hex');
}

export function createFunPersonaLoreTaskRepository({ getDatabase = getDb } = {}) {
  function createDraft({ scopeKey, requestMessageId, authorJid, expiresAt, matchesFact }) {
    const db = getDatabase();
    return db.transaction(() => {
      const existing = db.prepare(`SELECT 1 FROM ${tasks} WHERE scope_key = ? AND request_message_id = ?`)
        .get(scopeKey, requestMessageId);
      if (existing) return { created: false };

      const groupFacts = db.prepare(`SELECT ${factColumns} FROM ${facts} WHERE scope_key = ? ORDER BY id`)
        .all(scopeKey);
      const snapshot = groupFacts
        .filter((fact) => matchesFact(fact.summary, keywordsOf(fact)))
        .map((fact) => ({ id: fact.id, version: factVersion(fact) }));
      db.prepare(`INSERT INTO ${tasks}
        (scope_key, request_message_id, author_jid, snapshot_json, status, expires_at)
        VALUES (?, ?, ?, ?, 'draft', ?)`)
        .run(scopeKey, requestMessageId, authorJid, JSON.stringify(snapshot), expiresAt);
      return { created: true, count: snapshot.length };
    }).immediate();
  }

  function markPreviewSent(scopeKey, requestMessageId, anchorMessageId) {
    return getDatabase().prepare(`UPDATE ${tasks}
      SET anchor_message_id = ?, status = 'awaiting'
      WHERE scope_key = ? AND request_message_id = ? AND status = 'draft' AND snapshot_json <> '[]'`)
      .run(anchorMessageId, scopeKey, requestMessageId).changes === 1;
  }

  function hasAnchor(scopeKey, anchorMessageId) {
    return Boolean(getDatabase().prepare(`SELECT 1 FROM ${tasks} WHERE scope_key = ? AND anchor_message_id = ?`)
      .get(scopeKey, anchorMessageId));
  }

  function cancel({ scopeKey, anchorMessageId, authorJid, now }) {
    return getDatabase().prepare(`UPDATE ${tasks} SET status = 'cancelled'
      WHERE scope_key = ? AND anchor_message_id = ? AND author_jid = ? AND status = 'awaiting'
        AND expires_at > ?`).run(scopeKey, anchorMessageId, authorJid, now).changes === 1;
  }

  function confirm({ scopeKey, anchorMessageId, authorJid, now }) {
    const db = getDatabase();
    return db.transaction(() => {
      const task = db.prepare(`SELECT * FROM ${tasks} WHERE scope_key = ? AND anchor_message_id = ?`)
        .get(scopeKey, anchorMessageId);
      if (!task || task.author_jid !== authorJid) return { reason: 'not-authorized' };
      if (task.status === 'cancelled') return { reason: 'cancelled' };
      if (task.status === 'completed') {
        return {
          receipt: JSON.parse(task.receipt_json),
          receiptSent: task.receipt_sent_at != null,
          removedFacts: [],
        };
      }
      if (now >= task.expires_at) return { reason: 'expired' };
      if (task.status !== 'awaiting') return { reason: 'preview-not-confirmed' };

      const selectFact = db.prepare(`SELECT ${factColumns} FROM ${facts} WHERE scope_key = ? AND id = ?`);
      const deleteFact = db.prepare(`DELETE FROM ${facts} WHERE scope_key = ? AND id = ?`);
      const receipt = { removed: 0, absent: 0, pending: 0 };
      const removedFacts = [];
      for (const { id, version } of JSON.parse(task.snapshot_json)) {
        const current = selectFact.get(scopeKey, id);
        if (!current) {
          receipt.absent += 1;
        } else if (factVersion(current) !== version) {
          receipt.pending += 1;
        } else {
          if (deleteFact.run(scopeKey, id).changes !== 1 || selectFact.get(scopeKey, id)) {
            throw new Error('[fun/personaLoreTask] scoped delete verification failed');
          }
          receipt.removed += 1;
          removedFacts.push({ id, summary: current.summary, keywords: keywordsOf(current) });
        }
      }
      if (receipt.removed) {
        db.prepare('DELETE FROM analytics.fun_group_persona WHERE scope_key = ?').run(scopeKey);
      }
      const updated = db.prepare(`UPDATE ${tasks} SET receipt_json = ?, status = 'completed'
        WHERE scope_key = ? AND anchor_message_id = ? AND status = 'awaiting'`)
        .run(JSON.stringify(receipt), scopeKey, anchorMessageId);
      if (updated.changes !== 1) throw new Error('[fun/personaLoreTask] failed to persist receipt');
      return { receipt, receiptSent: false, removedFacts };
    }).immediate();
  }

  function markReceiptSent(scopeKey, anchorMessageId, now) {
    getDatabase().prepare(`UPDATE ${tasks} SET receipt_sent_at = ?
      WHERE scope_key = ? AND anchor_message_id = ? AND status = 'completed' AND receipt_sent_at IS NULL`)
      .run(now, scopeKey, anchorMessageId);
  }

  return { createDraft, markPreviewSent, hasAnchor, cancel, confirm, markReceiptSent };
}
