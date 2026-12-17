// Default scrape tuning.
//
// Artists and their per-platform handles are NOT configured here — they live in
// the app's accounts store (userData/accounts.json), created through the UI.
// The previous `artist` / `platforms` block here was a single developer's
// personal test setup (one specific artist + handles): dead config that was
// never read and only confused a fresh install. The ONLY value this file
// actually feeds is the default per-platform post cap below
// (scraper-runner.js reads `scrape.maxPostsPerPlatform`).
module.exports = {
  scrape: {
    maxPostsPerPlatform: 20,
  },
};
