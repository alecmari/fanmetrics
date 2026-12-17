// adapters/investigations-adapter.js — the async boundary for saved Explore
// questions (window.api.v2.investigations.*, migration 047).
//
// A saved investigation is a QUESTION, never an answer:
//   { id, name, family, params, segment, personaId, personaName, personaMissing,
//     hiddenPlatforms, question, createdAt, updatedAt }
//
// The answer is RE-RUN against the current captures wherever the question is
// opened or pinned (screens/explore/answer.js). Nothing in this file computes,
// caches or transports a figure — that is what makes a pinned answer on Today
// honest: the same chips over the same captures return the same answer, so an
// answer that changed means the captures changed and nothing else.
//
// THE READ IS THREE-STATE, and the three are never merged:
//   { investigations: [...], read: true  }  — the store answered, N questions
//   { investigations: [],    read: true  }  — the store answered, none saved
//   { investigations: [],    read: false }  — the store could NOT be read
// A surface that collapses the third into the second would print "none saved"
// over a failed read, which is the fabricated-empty failure this app's absence
// engine exists to prevent.
//
// Adapter rule: imports from lib.js only — no view imports, no DOM.

/** loadSavedInvestigationsVM(accountId) → { investigations, read, generatedAt }. Never throws. */
export async function loadSavedInvestigationsVM(accountId) {
  if (!accountId) return { investigations: [], read: false, generatedAt: null };
  try {
    const result = await window.api.v2.investigations.list(accountId);
    const rows = (result && Array.isArray(result.investigations)) ? result.investigations : [];
    // `generatedAt` is the read model's own "the read ran" marker: a frozen
    // EMPTY spread carries null, a real (even empty) read carries an ISO stamp.
    const read = !!(result && result.generatedAt);
    return {
      investigations: read ? rows.map(normalizeInvestigation) : [],
      read,
      generatedAt: (result && result.generatedAt) || null,
    };
  } catch (_) {
    return { investigations: [], read: false, generatedAt: null };
  }
}

/** Defensive shaping — a row that lost its params blob still lists and deletes. */
export function normalizeInvestigation(row) {
  const r = row && typeof row === 'object' ? row : {};
  return {
    id: String(r.id || ''),
    accountId: r.accountId || null,
    name: String(r.name || 'Untitled question'),
    family: String(r.family || ''),
    params: (r.params && typeof r.params === 'object' && !Array.isArray(r.params)) ? { ...r.params } : {},
    segment: String(r.segment || 'investigations'),
    personaId: r.personaId || null,
    personaName: String(r.personaName || ''),
    personaMissing: r.personaMissing === true,
    hiddenPlatforms: Array.isArray(r.hiddenPlatforms) ? r.hiddenPlatforms.map(String) : [],
    question: String(r.question || ''),
    createdAt: r.createdAt || null,
    updatedAt: r.updatedAt || null,
  };
}

/**
 * saveInvestigation(accountId, payload) → { ok, investigation } | { ok:false, error }.
 *
 * `payload` MUST carry every input the answer depends on — family, that family's
 * chip values, the persona scope, and the muted platform set. The old app's
 * saved views dropped the last two and silently reopened a different question;
 * the shape is spelled out here so a caller cannot omit them by accident.
 */
export async function saveInvestigation(accountId, payload = {}) {
  if (!accountId) return { ok: false, error: 'No active artist' };
  try {
    const result = await window.api.v2.investigations.save(accountId, payload);
    if (result && result.ok) return { ok: true, investigation: normalizeInvestigation(result.investigation) };
    return { ok: false, error: (result && result.error) || 'Could not save this question' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Could not save this question' };
  }
}

/** renameInvestigation(accountId, id, name) → { ok, investigation } | { ok:false, error }. */
export async function renameInvestigation(accountId, id, name) {
  if (!accountId || !id) return { ok: false, error: 'accountId and id are required' };
  try {
    const result = await window.api.v2.investigations.rename(accountId, id, name);
    if (result && result.ok) return { ok: true, investigation: normalizeInvestigation(result.investigation) };
    return { ok: false, error: (result && result.error) || 'Could not rename this question' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Could not rename this question' };
  }
}

/** deleteInvestigation(accountId, id) → { ok, removed } | { ok:false, error }. */
export async function deleteInvestigation(accountId, id) {
  if (!accountId || !id) return { ok: false, error: 'accountId and id are required' };
  try {
    const result = await window.api.v2.investigations.delete(accountId, id);
    if (result && result.ok) return { ok: true, removed: result.removed || 0 };
    return { ok: false, error: (result && result.error) || 'Could not delete this question' };
  } catch (err) {
    return { ok: false, error: err && err.message ? err.message : 'Could not delete this question' };
  }
}
