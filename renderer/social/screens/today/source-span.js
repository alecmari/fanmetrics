// screens/today/source-span.js — thin re-export (optimize-16 w0-3, 2026-09-25).
//
// The like-for-like rule now lives in ONE place:
//   main:     electron/v2/read-models/presentation/audience-change.js
//   renderer: adapters/_shared/audience-change.js (its behaviour-identical twin)
// This path stays so existing imports keep working. New code imports
// `platformAudienceChange` / `formatAudienceChange` from the shared module and
// never differences a series by hand.
//
// Behaviour notes carried by the shared rule (changed here on 2026-09-25):
//   · sources match on the exact string; null / '' is one untagged source and
//     the legacy store's literal 'unknown' stays its own recorded source (the
//     same semantics the dashboard's 7-day change and Audience's chainedIndex
//     now use);
//   · a reading whose value is missing ('' / null / non-finite) is dropped,
//     never read as 0.
export { sameSourceSpan, withSources } from '../../adapters/_shared/audience-change.js';
