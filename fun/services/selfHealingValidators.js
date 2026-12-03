const ACTIONS = new Set(['fix_author', 'fix_text', 'merge_duplicates', 'promote_confidence', 'flag_unverifiable', 'delete', 'downgrade', 'suppress', 'integrity_fix', 'report']);
const DOMAIN_ACTIONS = {
  // memory_lore é lore do grupo: a auditoria valida veracidade/autoria/duplicidade,
  // nunca propõe exclusão (delete) — conteúdo pesado/humor BR é cultura do grupo.
  memory_lore: new Set(['fix_author', 'fix_text', 'merge_duplicates', 'flag_unverifiable', 'report']),
  conversation_memory: new Set(['promote_confidence', 'downgrade', 'suppress', 'merge_duplicates', 'delete', 'report']),
  economy: new Set(['integrity_fix', 'report', 'delete']),
  profile: new Set(['integrity_fix', 'report', 'delete']),
};
const LOW = new Set(['fix_author', 'fix_text', 'merge_duplicates', 'promote_confidence', 'flag_unverifiable', 'report']);

export function riskForAction(action) { return LOW.has(action) ? 'low' : 'high'; }

/**
 * Normalização NÃO destrutiva usada para comparar fatos (texto E factKey):
 * Unicode NFC (grafia composta ≡ decomposta), caixa e colapso de espaços.
 * Diacríticos são PRESERVADOS: "coco" e "cocô" são preferências distintas e não
 * podem ser mescladas. Números, sinais e pontuação também são preservados, para
 * que "2 cafés" nunca vire "3 cafés" nem "sem açúcar" vire "com açúcar".
 */
const normalizeFactValue = (value) =>
  String(value ?? '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
    .normalize('NFC');

const pickScope = (item) => String(item.scopeKey ?? item.scope_key ?? '').trim();
const pickType = (item) => String(item.memoryType ?? item.memory_type ?? item.factType ?? item.fact_type ?? item.category ?? item.kind ?? '').trim();
const pickSubject = (item) => {
  const direct = item.subjectUserJid ?? item.subject_user_jid ?? item.subjectJid ?? item.subject_jid ?? item.subject ?? item.authorJid ?? item.author_jid ?? '';
  if (direct) return String(direct).trim();
  if (Array.isArray(item.subjects) && item.subjects.length) {
    return item.subjects.map((s) => String(s || '').trim()).filter(Boolean).sort().join(',');
  }
  return '';
};
const pickTarget = (item) => String(item.targetUserJid ?? item.target_user_jid ?? item.targetJid ?? item.target_jid ?? '').trim();
const pickFactKey = (item) => String(item.factKey ?? item.fact_key ?? '').trim();
const pickFactText = (item) => String(item.factText ?? item.fact_text ?? item.text ?? item.summary ?? '').trim();

/**
 * Duplicidade só é automática quando os fatos são idênticos depois da
 * normalização acima. Semelhança textual (Jaccard/overlap de tokens, sinônimos
 * ou heurísticas de polaridade) NÃO autoriza merge: F28 exige revisão explícita
 * nesse cenário, porque fatos distintos podem compartilhar a mesma coleção de
 * tokens ("gosto de 2 cafés" × "gosto de 3 cafés", "café sem açúcar" × "café com
 * açúcar") e a supressão automática tornaria um deles invisível na recuperação.
 */
export function areFactsCompatibleDuplicates(keep, drop) {
  if (!keep || !drop) return false;
  if (pickScope(keep) !== pickScope(drop)) return false;
  if (pickType(keep) !== pickType(drop)) return false;
  if (pickSubject(keep) !== pickSubject(drop)) return false;
  if (pickTarget(keep) !== pickTarget(drop)) return false;

  const keepKey = normalizeFactValue(pickFactKey(keep));
  const dropKey = normalizeFactValue(pickFactKey(drop));
  if ((keepKey || dropKey) && keepKey !== dropKey) return false;

  const keepText = normalizeFactValue(pickFactText(keep));
  const dropText = normalizeFactValue(pickFactText(drop));
  if (!keepText || !dropText) return false;
  return keepText === dropText;
}
export function validateFindingsPayload(payload, { domain = 'memory_lore', factsById = new Map() } = {}) {
  if (!payload || payload.domain !== domain || !DOMAIN_ACTIONS[domain] || !Array.isArray(payload.findings)) return { ok: false, reason: 'invalid-payload' };
  const findings = [];
  for (const item of payload.findings) {
    if (!item || !ACTIONS.has(item.action) || !DOMAIN_ACTIONS[domain].has(item.action) || !Number.isInteger(item.confidence) || item.confidence < 0 || item.confidence > 100 || !item.targetId || !factsById.has(String(item.targetId))) continue;
    if ((item.action === 'fix_author' && !/^[^\s@]+@s\.whatsapp\.net$/.test(String(item.suggestedAuthorJid || ''))) || (item.action === 'fix_text' && String(item.suggestedText || '').trim().length < 6)) continue;
    if ((item.action === 'promote_confidence' || item.action === 'downgrade') && (!Number.isFinite(Number(item.suggestedConfidence)) || Number(item.suggestedConfidence) < 0 || Number(item.suggestedConfidence) > 1)) continue;
    if (item.action === 'merge_duplicates') {
      if (!item.duplicateId || !factsById.has(String(item.duplicateId)) || String(item.duplicateId) === String(item.targetId)) continue;
      if (!areFactsCompatibleDuplicates(factsById.get(String(item.targetId)), factsById.get(String(item.duplicateId)))) continue;
    }
    findings.push({ ...item, targetId: String(item.targetId), riskLevel: riskForAction(item.action) });
  }
  return { ok: true, findings };
}
export function validateEvidenceFinding(finding, evidence, fact, similarityThreshold = 0.5) {
  if (finding.action === 'flag_unverifiable' || finding.action === 'report' || finding.action === 'promote_confidence' || finding.action === 'merge_duplicates') return { ok: true };
  if (!evidence || evidence.scopeKey !== fact.scopeKey || evidence.similarity < similarityThreshold) return { ok: false, reason: 'evidence-mismatch' };
  if (finding.action === 'fix_author' && evidence.authorJid !== finding.suggestedAuthorJid) return { ok: false, reason: 'author-mismatch' };
  if (finding.action === 'fix_text' && evidence.similarity < similarityThreshold) return { ok: false, reason: 'text-mismatch' };
  return { ok: true };
}
