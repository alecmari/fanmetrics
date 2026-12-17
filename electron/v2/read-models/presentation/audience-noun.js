'use strict';

// presentation/audience-noun.js — what a platform's audience figure counts,
// in a person's word (1.9 Plan F, task 7 fix round 1).
//
// A for-Artists streaming service and YouTube Music count listeners;
// Instagram's city figures are follower_demographics, so followers; YouTube's
// geography is views. The registry has no noun of its own, so this one small
// map is the place every Plan F string takes the word from. A key this does
// not know is "people", never "listeners".
//
//   audienceNoun(platformKey, n = 2) → 'listener' | 'listeners' | 'follower' | ... | 'person' | 'people'
//   audienceKind(platformKey)        → 'listeners' | 'followers' | 'views' | 'people'

const { baseStreamingPlatform, isForArtistsService, isRoundedService } = require('./platform-registry');

const WORDS = Object.freeze({
  listeners: ['listener', 'listeners'],
  followers: ['follower', 'followers'],
  views: ['view', 'views'],
  people: ['person', 'people'],
});

const KIND_BY_PLATFORM = Object.freeze({
  instagram: 'followers',
  facebook: 'followers',
  tiktok: 'followers',
  soundcloud: 'followers',
  twitter: 'followers',
  x: 'followers',
  threads: 'followers',
  youtube: 'views',
});

function audienceKind(platformKey) {
  if (platformKey == null || platformKey === '') return 'people';
  if (isForArtistsService(platformKey) || isRoundedService(platformKey)) return 'listeners';
  const base = String(baseStreamingPlatform(platformKey) || platformKey).toLowerCase().replace(/_\d+$/, '');
  return Object.hasOwn(KIND_BY_PLATFORM, base) ? KIND_BY_PLATFORM[base] : 'people';
}

function audienceNoun(platformKey, n = 2) {
  const [one, many] = WORDS[audienceKind(platformKey)];
  return n === 1 ? one : many;
}

module.exports = { audienceNoun, audienceKind };
