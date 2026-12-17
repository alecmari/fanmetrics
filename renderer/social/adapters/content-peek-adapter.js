// adapters/content-peek-adapter.js — Content's one read for Peek on a post
// that is not in the loaded universe (1.9 Plan D, Content Task 7).
//
//   loadPostForPeek(accountId, postId) -> Promise<detail | null>
//
// One call to the post detail read model (v2:postDetail:load), already used by
// the post page. The answer is the read model's own `post` (caption,
// coverUrl, platform, publishedAt, latest { views, likes, comments,
// capturedAt, sourceFacts }), untouched; null when the channel is missing,
// the id is not a post id, or the read fails. Read only: nothing is written
// and nothing is captured.

export async function loadPostForPeek(accountId, postId) {
  const id = Number(postId);
  if (!accountId || !Number.isInteger(id) || id <= 0) return null;
  const api = typeof window !== 'undefined' && window.api && window.api.v2 && window.api.v2.postDetail;
  if (!api || typeof api.load !== 'function') return null;
  try {
    const res = await api.load(accountId, id, { commentSort: 'top' });
    return res && !res.error && res.post && typeof res.post === 'object' ? res.post : null;
  } catch (_) {
    return null;
  }
}
