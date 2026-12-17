'use strict';

// ═════════════════════════════════════════════════════════════════════════════
// WAVE C · SubmitHub passive DDP lane — spec §2.3 + §5
//
// ┌───────────────────────────────────────────────────────────────────────────┐
// │  ⚠  THE DDP FRAMES IN THIS FILE ARE **SYNTHETIC**.                        │
// │                                                                           │
// │  No real SubmitHub WebSocket frame has ever been recorded. The census      │
// │  recorder could not observe the socket: the whole sh-walkthrough-1 session │
// │  yielded exactly TWO JSON bodies worth keeping (`api/get-share-data` and   │
// │  the `sockjs/info` handshake), and the fixtures README states plainly that │
// │  "SubmitHub replay fixtures await the wave-A WS observer".                 │
// │                                                                           │
// │  Every `a[...]` frame below was therefore CONSTRUCTED IN THIS FILE from    │
// │  the PUBLIC Meteor DDP / SockJS protocol plus the one real `sockjs/info`   │
// │  fixture. They prove the DECODER and the CLASSIFIER behave as specified.   │
// │  They CANNOT prove that SubmitHub's real collections carry these field     │
// │  names — that is exactly why the classifier routes by field SHAPE and why  │
// │  anything it cannot classify is recorded and surfaced rather than guessed. │
// │                                                                           │
// │  ⇒ OPEN ITEM FOR THE MORNING GATE: validate this lane against a LIVE       │
// │    SubmitHub socket. Until that happens, treat the classified-row paths    │
// │    as unproven against production and the unclassified path as the         │
// │    expected outcome. See the wave report.                                  │
// └───────────────────────────────────────────────────────────────────────────┘
// ═════════════════════════════════════════════════════════════════════════════

const test = require('node:test');
const assert = require('node:assert');

const sh = require('../electron/capture/shapers/submithub');
const { replayFixtures } = require('./helpers/capture-replay-fixtures.js');
const { CaptureRun } = require('../electron/capture/capture-session');
const { ROLE_SATISFIED } = require('../electron/internal-tier/observer/capture-session');

// ── SYNTHETIC frame builders ─────────────────────────────────────────────────

/** SYNTHETIC: wrap DDP messages in a SockJS `a[...]` array frame. */
function sockjsFrame(...ddpMessages) {
  return `a${JSON.stringify(ddpMessages.map((m) => JSON.stringify(m)))}`;
}

/** SYNTHETIC: a DDP `added` document. */
function added(collection, id, fields) {
  return { msg: 'added', collection, id, fields };
}

/** SYNTHETIC: a document whose SHAPE is a submission row (curator + status + track). */
function synthSubmissionDoc(i, over) {
  return added('shSubmissions', `sub${i}`, {
    blogId: `blog${i}`,
    blogName: `Synthetic Curator ${i}`,
    blogType: 'Spotify playlist',
    status: i % 2 === 0 ? 'approved' : 'declined',
    songId: `song${i}`,
    songSlug: `synthetic-song-${i}`,
    songTitle: `Synthetic Song ${i}`,
    artistName: 'Synthetic Artist',
    respondedAt: '2026-08-01T00:00:00.000Z',
    feedback: 'synthetic curator feedback',
    credits: 2,
    ...(over || {}),
  });
}

/** SYNTHETIC: a document whose SHAPE is a song row (slug/title + a count). */
function synthSongDoc(i, over) {
  return added('shSongs', `sng${i}`, {
    slug: `synthetic-song-${i}`,
    title: `Synthetic Song ${i}`,
    artistName: 'Synthetic Artist',
    submissionCount: 30 + i,
    approvedCount: 5,
    ...(over || {}),
  });
}

/** SYNTHETIC: a document whose shape matches NEITHER rule — the honest case. */
function synthUnknownDoc() {
  return added('shSomethingElse', 'x1', {
    someOpaqueFlag: true,
    nestedThing: { a: 1 },
    counterValue: 7,
  });
}

// A DOM poll result matching the shipping submithub domScript contract.
const DOM_SONGLIST = {
  route: 'submissions',
  accountName: 'synthetic-login',
  songs: [{ artist: 'Synthetic Artist', title: 'Synthetic Song 1', slug: 'synthetic-song-1', recipients: 30, responses: 12, approved: 5, shared: 3 }],
};
const DOM_ACTIVITY = {
  route: 'activity',
  songCtx: { slug: 'synthetic-song-1', artistName: 'Synthetic Artist', trackTitle: 'Synthetic Song 1' },
  responses: [{ curatorName: 'Synthetic Curator 1', curatorType: 'Spotify playlist', credits: 2, date: 'Aug 1, 2026', rawStatus: 'Declined', feedback: 'dom feedback', playlistName: null, playlistUrl: null, playlistSaves: null }],
};

// ═════════════════════════════════════════════════════════════════════════════
// §5 — socket claiming
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: matchesSocket claims the SubmitHub SockJS transport and NOTHING else', () => {
  assert.equal(typeof sh.matchesSocket, 'function', 'the WS lane opt-in must exist');
  const CLAIMED = [
    'wss://www.submithub.com/sockjs/123/abcdefg/websocket',
    'ws://www.submithub.com/sockjs/123/abcdefg/websocket',
    'wss://submithub.com/sockjs/000/xyz/websocket',
    'wss://api.submithub.com/sockjs/1/a/websocket',
  ];
  for (const u of CLAIMED) assert.equal(sh.matchesSocket(u), true, u);

  const REJECTED = [
    'wss://evil.example/sockjs/1/a/websocket',
    'wss://submithub.com.evil.example/sockjs/1/a/websocket',
    'wss://notsubmithub.com/sockjs/1/a/websocket',
    'https://www.submithub.com/sockjs/info',       // not a socket URL
    'wss://www.submithub.com/other/socket',        // not the sockjs transport
    'wss://intercom.io/sockjs/1/a/websocket',      // third-party widget
    '', null, undefined, 42,
  ];
  for (const u of REJECTED) assert.equal(sh.matchesSocket(u), false, String(u));
});

test('submithub: the one REAL fixture we have confirms the socket transport is enabled', () => {
  // The `sockjs/info` handshake is one of only two JSON bodies the census kept
  // for SubmitHub, and it is the entire published basis for this lane.
  const info = replayFixtures('submithub').find((f) => /sockjs-info/.test(f.name));
  assert.ok(info, 'the sockjs/info fixture must exist');
  assert.equal(info.envelope.body.websocket, true,
    'the server advertises the websocket transport — the frames DO exist, we just have not recorded one');
});

test('submithub: the HTTP matcher still claims nothing — the socket is the lane', () => {
  assert.strictEqual(sh.matches('https://www.submithub.com/anything'), null);
  assert.deepEqual(sh.matchers, [], 'no HTTP matchers; SubmitHub has no replayable JSON API');
});

// ═════════════════════════════════════════════════════════════════════════════
// SockJS envelope decoding
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: SockJS control frames (o / h / c) carry no payload', () => {
  assert.deepEqual(sh._unwrapSockJs('o'), []);
  assert.deepEqual(sh._unwrapSockJs('h'), []);
  assert.deepEqual(sh._unwrapSockJs('c[3000,"Go away!"]'), []);
});

test('submithub: an `a[...]` array frame unwraps to its DDP message strings', () => {
  const frame = sockjsFrame({ msg: 'ping' }, { msg: 'pong' });
  const msgs = sh._unwrapSockJs(frame);
  assert.equal(msgs.length, 2);
  assert.deepEqual(JSON.parse(msgs[0]), { msg: 'ping' });
});

test('submithub: an `m"…"` single-message frame unwraps too', () => {
  const frame = `m${JSON.stringify(JSON.stringify({ msg: 'added', collection: 'c', id: '1', fields: {} }))}`;
  const msgs = sh._unwrapSockJs(frame);
  assert.equal(msgs.length, 1);
  assert.equal(JSON.parse(msgs[0]).collection, 'c');
});

test('submithub: NON-JSON and malformed frames are dropped SILENTLY, never half-parsed', () => {
  // A truncated JSON parse is a silent corruption vector — nothing is ever
  // parsed on a best-effort basis (§5).
  const JUNK = ['a[unterminated', 'a{"not":"an array"}', 'm{bad}', 'zzz', '', 'a[1,2,3]', '<html>'];
  for (const f of JUNK) {
    assert.doesNotThrow(() => sh._unwrapSockJs(f), f);
    const out = sh._unwrapSockJs(f);
    assert.ok(Array.isArray(out), f);
    assert.ok(out.every((s) => typeof s === 'string'), `${f} yielded a non-string element`);
  }
  assert.deepEqual(sh._unwrapSockJs('a[1,2,3]'), [], 'non-string array elements are not DDP messages');
});

test('submithub: only added/changed/removed are routed; session traffic is IGNORED', () => {
  // ping/pong/connect/result/updated can carry session tokens — they are never
  // decoded into anything.
  for (const msg of ['ping', 'pong', 'ready', 'nosub', 'connect', 'connected', 'result', 'updated', 'sub', 'method']) {
    assert.strictEqual(sh._decodeDdp(JSON.stringify({ msg, collection: 'c', id: '1', fields: { a: 1 } })), null, msg);
  }
  const ok = sh._decodeDdp(JSON.stringify(added('c', '1', { a: 1 })));
  assert.equal(ok.msg, 'added');
  assert.equal(ok.collection, 'c');
  // A document-bearing message with no collection is not routable.
  assert.strictEqual(sh._decodeDdp(JSON.stringify({ msg: 'added', id: '1', fields: {} })), null);
  assert.strictEqual(sh._decodeDdp('not json'), null);
});

// ═════════════════════════════════════════════════════════════════════════════
// §2.3 — classification BY FIELD SHAPE, never by collection name
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: a submission is identified by curator + status + track, not by its collection name', () => {
  const shape = { blogId: 'b1', status: 'approved', songId: 's1' };
  assert.equal(sh._classifyDdpDoc(shape), 'submission');

  // REVERT-DETECTOR: a name-based classifier would key off `collection`, which
  // _classifyDdpDoc is not even given. Renaming the collection changes nothing:
  const state = sh.createState();
  sh.wsFrame(sockjsFrame(added('totallyDifferentName', 'z1', shape)), state);
  assert.equal(state.wsSubmissionsByKey.size, 1, 'the SHAPE decided, not the name');

  // Remove any one of the three required signals and it is no longer a submission.
  assert.strictEqual(sh._classifyDdpDoc({ status: 'approved', songId: 's1' }), null, 'no curator identity');
  assert.strictEqual(sh._classifyDdpDoc({ blogId: 'b1', songId: 's1' }), null, 'no status');
  assert.strictEqual(sh._classifyDdpDoc({ blogId: 'b1', status: 'approved' }), null, 'no track reference');
});

test('submithub: a song is identified by slug/title + a NUMERIC count', () => {
  assert.equal(sh._classifyDdpDoc({ slug: 's', submissionCount: 30 }), 'song');
  assert.equal(sh._classifyDdpDoc({ title: 'T', numSubmissions: 4 }), 'song');
  assert.strictEqual(sh._classifyDdpDoc({ slug: 's' }), null, 'a slug alone is not a song row');
  assert.strictEqual(sh._classifyDdpDoc({ slug: 's', submissionCount: 'many' }), null,
    'a non-numeric count is not a count');
  assert.strictEqual(sh._classifyDdpDoc({}), null);
  assert.strictEqual(sh._classifyDdpDoc(null), null);
});

// ═════════════════════════════════════════════════════════════════════════════
// THE ACCEPTANCE GATE: unclassified collections are RECORDED AND SURFACED
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: an unclassified collection is recorded, surfaced, and satisfies NO role', () => {
  const state = sh.createState();
  const res = sh.wsFrame(sockjsFrame(synthUnknownDoc()), state);

  // REVERT-DETECTOR: any name-guessing fallback ("this looks like submissions")
  // would put a role in here.
  assert.deepEqual(res.roles, [], 'an unclassifiable frame satisfies nothing — it is never guessed');
  assert.ok(res.degraded.includes('unclassified-frames'));

  // Recorded, with its name and its field KEY LIST.
  const rec = state.wsUnclassifiedByCollection.get('shSomethingElse');
  assert.ok(rec, 'the collection is recorded');
  assert.deepEqual([...rec.fieldKeys].sort(), ['counterValue', 'nestedThing', 'someOpaqueFlag']);

  // Surfaced through the channel capture-session counts.
  const issue = state._domIssues.find((i) => i.type === 'submithub_ws_unclassified');
  assert.ok(issue, 'surfaced as a capture issue');
  assert.equal(issue.collection, 'shSomethingElse');
  assert.deepEqual(issue.fieldKeys.sort(), ['counterValue', 'nestedThing', 'someOpaqueFlag']);

  // And carried in the payload, so the gap is visible in the ledger too.
  const tagged = sh.buildPayload(state).signals.tagged.ws;
  assert.equal(tagged.unclassified.length, 1);
  assert.equal(tagged.unclassified[0].collection, 'shSomethingElse');
  assert.deepEqual(tagged.unclassified[0].fieldKeys.sort(), ['counterValue', 'nestedThing', 'someOpaqueFlag']);
});

test('submithub: EVERY distinct collection name is recorded, classified or not', () => {
  const state = sh.createState();
  sh.wsFrame(sockjsFrame(synthSubmissionDoc(1), synthSongDoc(1), synthUnknownDoc()), state);
  assert.deepEqual([...state.wsCollections.keys()].sort(), ['shSomethingElse', 'shSongs', 'shSubmissions']);
  const tagged = sh.buildPayload(state).signals.tagged.ws;
  assert.equal(tagged.collections.length, 3, 'the full runtime-discovered collection list');
  assert.equal(tagged.unclassified.length, 1, 'only one of them defeated the shape test');
});

test('submithub: an unclassified collection is recorded ONCE, with its keys accumulated', () => {
  const state = sh.createState();
  sh.wsFrame(sockjsFrame(added('shWeird', 'a', { alpha: 1 })), state);
  sh.wsFrame(sockjsFrame(added('shWeird', 'b', { beta: 2 })), state);
  sh.wsFrame(sockjsFrame(added('shWeird', 'c', { alpha: 3 })), state);

  const issues = state._domIssues.filter((i) => i.type === 'submithub_ws_unclassified');
  assert.equal(issues.length, 1, 'one entry per COLLECTION, not per frame');
  assert.deepEqual(issues[0].fieldKeys.sort(), ['alpha', 'beta'], 'but every field key seen is accumulated');
  assert.equal(state.wsUnclassifiedByCollection.get('shWeird').count, 3);
});

test('submithub: unclassified collections degrade the RUN and never satisfy a step', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleDom(DOM_SONGLIST);
  run.handleDom(DOM_ACTIVITY);
  assert.equal(run.getStatus().degraded.is, false, 'a clean DOM-only run is not degraded');

  const satisfiedBefore = run.getStatus().steps.filter((s) => s.state === ROLE_SATISFIED).length;
  run.handleWsFrame(sockjsFrame(synthUnknownDoc()));

  const st = run.getStatus();
  assert.equal(st.degraded.is, true);
  assert.ok(st.degraded.reasons.includes('unclassified-frames'));
  assert.equal(st.degraded.detail.unclassifiedFrames, 1);
  assert.equal(st.steps.filter((s) => s.state === ROLE_SATISFIED).length, satisfiedBefore,
    'the unclassified frame satisfied nothing new');
});

test('submithub: CAPTURE_DIAG logs collection names and field KEYS only — never a value', () => {
  const prev = process.env.CAPTURE_DIAG;
  const lines = [];
  const realLog = console.log;
  process.env.CAPTURE_DIAG = '1';
  // eslint-disable-next-line no-console
  console.log = (...a) => lines.push(a.join(' '));
  try {
    const state = sh.createState();
    sh.wsFrame(sockjsFrame(added('shSecret', 'i1', {
      opaqueToken: 'SUPER-SECRET-VALUE-9f3a',
      emailish: 'someone@example.test',
      counterValue: 12345,
    })), state);
  } finally {
    // eslint-disable-next-line no-console
    console.log = realLog;
    if (prev === undefined) delete process.env.CAPTURE_DIAG; else process.env.CAPTURE_DIAG = prev;
  }
  const joined = lines.join('\n');
  assert.match(joined, /shSecret/, 'the collection NAME is logged');
  assert.match(joined, /opaqueToken/, 'the field KEYS are logged');
  for (const secret of ['SUPER-SECRET-VALUE-9f3a', 'someone@example.test', '12345']) {
    assert.ok(!joined.includes(secret), `a field VALUE (${secret}) must never be logged`);
  }
});

// ═════════════════════════════════════════════════════════════════════════════
// Classified frames → roles (SYNTHETIC — unvalidated against production)
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: SYNTHETIC classified submission frames satisfy activityBlocks with source ws', () => {
  const state = sh.createState();
  const res = sh.wsFrame(sockjsFrame(synthSubmissionDoc(1), synthSubmissionDoc(2)), state);
  assert.deepEqual(res.roles, ['activityBlocks']);
  assert.equal(res.coverage.activityBlocks.source, 'ws');
  assert.equal(res.coverage.activityBlocks.observed, 2);
  assert.ok(!res.degraded, 'nothing was unclassified in this frame');
});

test('submithub: SYNTHETIC classified song frames satisfy songList with source ws', () => {
  const state = sh.createState();
  const res = sh.wsFrame(sockjsFrame(synthSongDoc(1), synthSongDoc(2)), state);
  assert.deepEqual(res.roles, ['songList']);
  assert.equal(res.coverage.songList.source, 'ws');
  assert.equal(state.wsSongsBySlug.size, 2);
});

test('submithub: a `changed` frame PATCHES its document; it never forks a second row', () => {
  const state = sh.createState();
  sh.wsFrame(sockjsFrame(synthSubmissionDoc(1, { status: 'pending', feedback: null })), state);
  assert.equal(state.wsSubmissionsByKey.size, 1);
  sh.wsFrame(sockjsFrame({ msg: 'changed', collection: 'shSubmissions', id: 'sub1', fields: { blogId: 'blog1', status: 'approved', songId: 'song1', feedback: 'now decided' } }), state);
  assert.equal(state.wsSubmissionsByKey.size, 1, 'still one submission');
  const row = [...state.wsSubmissionsByKey.values()][0];
  assert.equal(row.rawStatus, 'approved', 'the patch applied');
  assert.equal(row.feedback, 'now decided');
});

test('submithub: a `removed` tombstone carries no fields and is not shaped into a row', () => {
  const state = sh.createState();
  const res = sh.wsFrame(sockjsFrame({ msg: 'removed', collection: 'shSubmissions', id: 'sub9' }), state);
  assert.equal(state.wsSubmissionsByKey.size, 0);
  assert.ok(!res || res.roles.length === 0);
  assert.ok(state.wsCollections.has('shSubmissions'), 'the collection name is still recorded');
});

// ═════════════════════════════════════════════════════════════════════════════
// DOM fallback stays intact; ws WINS on merge; source flips to `both`
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: a DOM-ONLY run still satisfies songList/activityBlocks with source dom', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleDom(DOM_SONGLIST);
  run.handleDom(DOM_ACTIVITY);

  const st = run.getStatus();
  const songList = st.steps.find((s) => s.role === 'songList');
  const activity = st.steps.find((s) => s.role === 'activityBlocks');
  // REVERT-DETECTOR: making the WS lane a precondition for these roles breaks
  // this outright — the DOM layer is a GENUINE fallback, not a placeholder.
  assert.equal(songList.state, ROLE_SATISFIED);
  assert.equal(activity.state, ROLE_SATISFIED);
  assert.equal(songList.source, 'dom');
  assert.equal(activity.source, 'dom');
});

test('submithub: adding a classifying frame flips the source to `both` WITHOUT duplicating rows', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleDom(DOM_SONGLIST);
  run.handleDom(DOM_ACTIVITY);
  const domRowCount = run.buildPayload().submissions.length;

  // The SAME submission, now arriving over the socket.
  run.handleWsFrame(sockjsFrame(synthSubmissionDoc(1, {
    songSlug: 'synthetic-song-1', songTitle: 'Synthetic Song 1', blogName: 'Synthetic Curator 1',
    status: 'declined',
  })));
  run.handleWsFrame(sockjsFrame(synthSongDoc(1, { slug: 'synthetic-song-1', title: 'Synthetic Song 1' })));

  const st = run.getStatus();
  assert.equal(st.steps.find((s) => s.role === 'songList').source, 'both');
  assert.equal(st.steps.find((s) => s.role === 'activityBlocks').source, 'both');
  assert.equal(run.buildPayload().submissions.length, domRowCount,
    'the same submission over two lanes is ONE row, not two');
});

test('submithub: on conflict the DDP frame WINS over the DOM row', () => {
  const state = sh.createState();
  sh.shapeDom(DOM_SONGLIST, state);
  sh.shapeDom({
    ...DOM_ACTIVITY,
    responses: [{ ...DOM_ACTIVITY.responses[0], feedback: 'dom feedback', credits: 2, rawStatus: 'Declined' }],
  }, state);
  sh.wsFrame(sockjsFrame(synthSubmissionDoc(1, {
    songSlug: 'synthetic-song-1', songTitle: 'Synthetic Song 1', blogName: 'Synthetic Curator 1',
    status: 'declined', feedback: 'ws feedback', credits: 9,
  })), state);

  const payload = sh.buildPayload(state);
  const row = payload.submissions.find((s) => s.curatorName === 'Synthetic Curator 1');
  assert.ok(row, 'the merged row exists');
  // REVERT-DETECTOR: without the provenance tiebreak in _foldRows the DOM row's
  // status rank decides and 'dom feedback' survives.
  assert.equal(row.feedback, 'ws feedback', 'the typed DDP document wins over the rendering of it');
  assert.equal(row.raw.source, 'ws');
});

test('submithub: a DOM-only song the socket never sent still lands (fallback intact)', () => {
  const state = sh.createState();
  sh.shapeDom({
    route: 'submissions', accountName: 'x',
    songs: [
      { artist: 'A', title: 'Only In The DOM', slug: 'only-dom', recipients: 1, responses: 0, approved: 0, shared: 0 },
      { artist: 'A', title: 'Synthetic Song 1', slug: 'synthetic-song-1', recipients: 30, responses: 12, approved: 5, shared: 3 },
    ],
  }, state);
  sh.wsFrame(sockjsFrame(synthSongDoc(1, { slug: 'synthetic-song-1' })), state);

  const slugs = sh._mergedSongs(state).map((s) => s.slug).sort();
  assert.deepEqual(slugs, ['only-dom', 'synthetic-song-1'], 'the DOM-only slug survives');
  const merged = sh._mergedSongs(state).find((s) => s.slug === 'synthetic-song-1');
  assert.equal(merged._source, 'ws', 'and the shared slug is owned by the socket');
});

test('submithub: with NO frames at all, the DOM lane behaves exactly as before', () => {
  const state = sh.createState();
  const a = sh.shapeDom(DOM_SONGLIST, state);
  const b = sh.shapeDom(DOM_ACTIVITY, state);
  assert.deepEqual(a.roles, ['songList']);
  assert.deepEqual(b.roles, ['activityBlocks']);
  assert.equal(a.coverage.songList.source, 'dom');
  const payload = sh.buildPayload(state);
  assert.ok(payload.submissions.length > 0);
  assert.ok(!payload.signals, 'no WS activity ⇒ no WS extension block at all');
});

// ═════════════════════════════════════════════════════════════════════════════
// §5 safety + PASSIVITY LAW
// ═════════════════════════════════════════════════════════════════════════════

test('submithub: PASSIVITY — nothing in the shaper can SEND on a socket or initiate a request', () => {
  const src = require('fs').readFileSync(require.resolve('../electron/capture/shapers/submithub.js'), 'utf8');
  const FORBIDDEN = [
    /new\s+WebSocket/, /\bfetch\s*\(/, /XMLHttpRequest/, /webSocketFrameSent/,
    /\bsocket\s*\.\s*send\s*\(/, /\bws\s*\.\s*send\s*\(/, /Network\.replayXHR/,
    /Runtime\.evaluate/, /Page\.navigate/, /Input\./, /navigator\s*\.\s*sendBeacon/,
    /new\s+EventSource/,
  ];
  for (const re of FORBIDDEN) assert.ok(!re.test(src), `submithub shaper must not contain ${re}`);
});

test('submithub: PASSIVITY — the DOM script contains no click/submit/fetch/navigation', () => {
  const src = sh.domScript;
  const FORBIDDEN = [
    /\.click\s*\(/, /\.submit\s*\(/, /\bfetch\s*\(/, /XMLHttpRequest/,
    /new\s+WebSocket/, /\.send\s*\(/, /location\s*\.\s*(?:href|assign|replace)\s*=/,
    /\.scrollIntoView\s*\(/, /window\s*\.\s*scrollTo\s*\(/, /\.dispatchEvent\s*\(/,
    /navigator\s*\.\s*sendBeacon/, /\.requestSubmit\s*\(/,
  ];
  for (const re of FORBIDDEN) assert.ok(!re.test(src), `submithub domScript must not contain ${re}`);
});

test('submithub: wsFrame never throws, on any input, and invents nothing', () => {
  const state = sh.createState();
  const JUNK = [null, undefined, '', 'o', 'h', 'c[1,"x"]', 'a[', 'a[null]', 'a[[]]',
    'a["not json"]', 'm"nope"', '{}', '[]', 'zzzz', 'a[123]', 'a[{"msg":"added"}]'];
  for (const f of JUNK) {
    assert.doesNotThrow(() => sh.wsFrame(f, state), JSON.stringify(f));
  }
  assert.equal(state.wsSubmissionsByKey.size, 0);
  assert.equal(state.wsSongsBySlug.size, 0);
  assert.equal(state.wsUnclassifiedByCollection.size, 0, 'junk is not "unclassified data" — it is not data');
});

test('submithub: a frame the run cannot use is a degraded signal, never a capture failure', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleDom(DOM_SONGLIST);
  run.handleDom(DOM_ACTIVITY);
  for (const junk of ['a[unterminated', 'zzz', 'h']) run.handleWsFrame(junk);

  const st = run.getStatus();
  assert.equal(st.counts.shaperErrors, 0, 'a decode miss is NOT a shaper error');
  assert.equal(st.counts.wsFrameErrors, 0);
  assert.equal(st.canImport, true, 'the run is still importable');
  assert.equal(st.steps.find((s) => s.role === 'songList').state, ROLE_SATISFIED);
});

test('submithub: raw frame text never reaches the payload or the status DTO', () => {
  const SECRET = 'RAW-FRAME-CANARY-8811';
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleDom(DOM_SONGLIST);
  run.handleWsFrame(sockjsFrame(added('shCanary', 'c1', { opaque: SECRET })));

  const dto = JSON.stringify(run.getStatus());
  assert.ok(!dto.includes(SECRET), 'no frame VALUE may appear in the status DTO');
  const payload = JSON.stringify(run.buildPayload());
  assert.ok(!payload.includes(SECRET), 'no frame VALUE may appear in the payload');
  // But the collection name and the field KEY are both visible — that is the point.
  assert.ok(payload.includes('shCanary'));
  assert.ok(payload.includes('opaque'));
});

test('submithub: frame counters are counts only, and reach the DTO', () => {
  const run = new CaptureRun('submithub', { accountId: 'a', runId: 'r' });
  run.handleWsFrame(sockjsFrame(synthSubmissionDoc(1)));
  run.handleWsFrame(sockjsFrame(synthSubmissionDoc(2)));
  run.handleWsFrame('h');
  const st = run.getStatus();
  assert.equal(st.counts.wsFrames, 3, 'every frame handed over is counted');
  assert.equal(st.counts.wsFrameErrors, 0);
  assert.equal(run.buildPayload().signals.tagged.ws.framesDecoded, 2);
});

test('submithub: §7 — the WS block rides a SIBLING key; legacy payload shape is untouched', () => {
  const state = sh.createState();
  sh.shapeDom(DOM_SONGLIST, state);
  sh.shapeDom(DOM_ACTIVITY, state);
  sh.wsFrame(sockjsFrame(synthUnknownDoc()), state);

  const payload = sh.buildPayload(state);
  assert.equal(payload.platform, 'submithub');
  assert.strictEqual(payload.artistRef.name, null, 'multi-artist attribution rule is unchanged');
  assert.ok(Array.isArray(payload.submithubSongStats));
  assert.ok(payload.signals.tagged.ws, 'the extension key exists');
  for (const s of payload.submissions) {
    assert.ok(Object.prototype.hasOwnProperty.call(s, 'artist'), 'per-row artist attribution survives');
  }
});
