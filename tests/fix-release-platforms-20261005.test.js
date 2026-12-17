'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { normalizeCoverUrl, guardedCoverFetch } = require('../electron/cover-fetch-guard');
const moduleUrl = (name) => 'file://' + path.resolve(__dirname, '..', 'renderer/social', name);
test('Apple artwork size templates resolve while untrusted hosts retain their URL', async () => {
  const raw = 'https://is4-ssl.mzstatic.com/image/thumb/Music221/cover.jpg/{w}x{h}{c}.jpg';
  const expected = 'https://is4-ssl.mzstatic.com/image/thumb/Music221/cover.jpg/600x600bb.jpg';
  assert.equal(normalizeCoverUrl(raw), expected);
  assert.equal(normalizeCoverUrl(raw.replace('{w}', '%7Bw%7D')), expected);
  assert.equal(normalizeCoverUrl('https://mzstatic.com.evil.example/{w}'), 'https://mzstatic.com.evil.example/{w}');
  let fetched;
  await guardedCoverFetch(raw, {}, { lookup: async () => [{ address: '23.1.2.3', family: 4 }], fetchImpl: async (url) => { fetched = url; return { status: 200 }; } });
  assert.equal(fetched, expected);
  await assert.rejects(guardedCoverFetch('https://localhost/{w}', {}, { lookup: async () => [{ address: '127.0.0.1', family: 4 }], fetchImpl: async () => { throw new Error('private target must not fetch'); } }), /blocked/);
});
test('weekly pace declines are measured against a preceding interval, not cumulative counts', async () => {
  const { paceChange } = await import(moduleUrl('screens/music/release/page-model.js'));
  const pts = [{ date:'2026-09-19', value:100 }, { date:'2026-09-26', value:200 }];
  assert.equal(paceChange(pts, { from:'2026-09-26', to:'2026-10-03', days:7, abs:50 }).dir, 'down');
  assert.equal(paceChange(pts, { from:'2026-09-26', to:'2026-10-03', days:7, abs:200 }).dir, 'up');
  assert.equal(paceChange(pts, { from:'2026-09-26', to:'2026-10-03', days:7, abs:100 }).dir, 'flat');
  assert.equal(paceChange(pts, { from:'2026-09-26', to:'2026-10-10', days:14, abs:100 }), null, 'gaps do not claim a trend');
  assert.equal(paceChange([{ date:'2026-09-19',value:200 },{ date:'2026-09-26',value:100 }], { from:'2026-09-26',days:7,abs:50 }),null,'restatements do not become a trend');
});
test('all-platform release headline distinguishes capture day from platform data-through day; the combined gain adds each service', async () => {
  const { renderReleasePage } = await import(moduleUrl('screens/music/release/page.js'));
  const vm={id:'release',title:'Test release',releaseDate:'2026-09-01',lanesTable:[{platformKey:'spotify',total:250},{platformKey:'applemusic',total:200}],
    lanesWeekly:{perPlatform:[{platform:'spotify',fromDate:'2026-09-26',toDate:'2026-10-03',spanDays:7,gain:50,lifetime:250},{platform:'applemusic',fromDate:'2026-09-26',toDate:'2026-10-03',spanDays:7,gain:100,lifetime:200}]},
    combinedGain:{gain:150,spanRange:{min:7,max:7},everySpanIsWindow:true,coverage:{n:2,of:2},tracks:null},
    combinedLifetime:{value:450,coverage:{n:2,of:2},dataThroughFrom:'2026-10-03',dataThroughTo:'2026-10-03',tracks:{withReading:1,total:1}},
    lifetimeByPlatform:[
      {platform:'spotify',label:'Spotify',lifetime:250,dataThrough:'2026-10-03',gain:50,spanDays:7,perWeek:50,fromDate:'2026-09-26',toDate:'2026-10-03',included:true},
      {platform:'applemusic',label:'Apple Music',lifetime:200,dataThrough:'2026-10-03',gain:100,spanDays:7,perWeek:100,fromDate:'2026-09-26',toDate:'2026-10-03',included:true}],
    tracksCoverage:{n:1,of:1},
    sparkChart:{dates:['2026-09-19','2026-09-26','2026-10-03'],series:[{platformKey:'spotify',points:[100,200,250]},{platformKey:'applemusic',points:[0,100,200]}]}};
  const html=renderReleasePage(vm,{artistName:'Elias',discography:{today:'2026-10-05',syncPlatforms:[{platformKey:'spotify',lastSyncedAt:'2026-10-05T20:12:48Z'},{platformKey:'apple',lastSyncedAt:'2026-10-05T20:08:40Z'}]}});
  const lead=html.slice(html.indexOf('id="rp-streams"'), html.indexOf('rp-col--week'));
  assert.match(lead,/Streams across all services/);
  assert.match(lead,/Spotify/);assert.match(lead,/Apple Music/);
  assert.match(lead,/\+150/, 'the combined gain adds each service over its own window');
  assert.match(lead,/Gained this week/, 'every span is 7 days');
  assert.match(lead,/450/);
  // 1.9 Plan D Releases, Task 8: the per-service rows are their own card; the
  // Read column keeps the data-through day and names the capture day apart.
  const svc=html.slice(html.indexOf('id="rp-services-card"'));
  assert.match(svc,/<span class="n rp-read-day">Oct 3<\/span><span class="rp-read-lag">captured Oct 5<\/span>/, 'capture day stays separate from the data-through day (Read column)');
  assert.doesNotMatch(lead,/streams on Spotify this week/);
});
