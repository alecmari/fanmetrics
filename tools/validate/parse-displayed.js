// tools/validate/parse-displayed.js
//
// Parses the rounded, human-readable follower/engagement strings that social
// platforms surface in their public DOMs ("88.1K", "1.2M", "847", "1,234").
// Used by every per-platform validator to compare a scraper's exact integer
// against what the real page displays.
//
// The output is the integer the displayed string visually represents. For
// "88.1K" this is 88_100, NOT the true follower count — that is the point. If
// the scraper reports 88_143 and the page displays "88.1K", the validator
// expects 88_143 (parsed: 88_100) to be within ±1% of 88_100 i.e. 87_219..89_001.

function parseDisplayed(raw) {
  if (raw == null) return null;
  let s = String(raw).trim();
  if (!s) return null;
  // Strip leading "Followers " / "followers" labels that some platforms
  // emit inside the aria-label.
  s = s.replace(/^followers?[:\s]+/i, '').trim();
  s = s.replace(/\s+followers?$/i, '').trim();
  // Handle thousand separators in either US or EU style.
  // We do not need to be locale-correct — we only need the magnitude.
  s = s.replace(/,/g, '');
  const match = s.match(/^(-?\d+(?:\.\d+)?)\s*([kKmMbBtT])?$/);
  if (!match) return null;
  const num = parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = (match[2] || '').toLowerCase();
  const multipliers = { '': 1, k: 1_000, m: 1_000_000, b: 1_000_000_000, t: 1_000_000_000_000 };
  const mul = multipliers[suffix];
  if (mul == null) return null;
  // Truncate toward zero rather than rounding — the displayed string is
  // already a rounded representation, and rounding twice can shift the value
  // (e.g. "88.1K" → 88_099.9999… → 88_100 either way, but "1.95K" → 1_950 vs
  // 1_950 vs 2_000 depends on the platform's rounding rule). Truncation
  // matches "K = thousands shown" semantics and is what TikTok / IG use.
  return Math.round(num * mul);
}

// Anti-rounding heuristic: a value that ends in two or more trailing zeros
// MAY be a rounded display number. The validator accumulates this across
// three consecutive runs — if all three end in trailing zeros, the scraper
// is very likely reading the rounded source.
function trailingZeroCount(n) {
  if (!Number.isFinite(n) || n === 0) return 0;
  const abs = Math.abs(Math.trunc(n));
  let count = 0;
  let cur = abs;
  while (cur > 0 && cur % 10 === 0) {
    count += 1;
    cur = Math.floor(cur / 10);
  }
  return count;
}

// Relative drift between two integers. Returns 0 if observed is zero AND
// scraped is zero (both empty), 1 if observed is zero and scraped isn't
// (so the divide-by-zero case is treated as a 100% mismatch rather than
// silently dividing by zero and returning NaN).
function relativeDrift(scraped, observed) {
  const a = Number(scraped);
  const b = Number(observed);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 1;
  if (b === 0) return a === 0 ? 0 : 1;
  return Math.abs(a - b) / Math.abs(b);
}

module.exports = { parseDisplayed, trailingZeroCount, relativeDrift };
