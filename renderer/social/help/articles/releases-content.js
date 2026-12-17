// help/articles/releases-content.js — Help articles: Releases, Content.
export const articles = [
  {
    id: 'release-page',
    section: 'releases',
    title: 'A release page',
    keywords: ['release', 'song', 'streams', 'spotify', 'week by week', 'tracks', 'placements', 'all time', 'release window'],
    body: [
      ['p', 'Open **Releases**, then click a song. The page reads from top to bottom.'],
      ['steps', [
        'The header: cover, title, and the **Release window** button for the launch weeks.',
        '**Spotify, week by week** shows this week’s change and how it compares with a usual week.',
        'Every other service gets one row. Services are never added into one total.',
        '**Placements** lists playlist approvals, with dates. **All time** gives each service’s own total and the date of its data.',
      ]],
    ],
  },
  {
    id: 'release-covers',
    section: 'releases',
    title: 'Covers',
    keywords: ['cover', 'artwork', 'image', 'find cover', 'suggested', 'wrong cover'],
    body: [
      ['p', 'Covers are found automatically and marked **Cover found automatically**, because a found cover is a good guess, not a certainty.'],
      ['p', 'On the Mac that captures, open the ••• menu on the release page:'],
      ['steps', [
        '**Find cover** looks for one now.',
        '**Use suggested cover** accepts a cover that was found earlier.',
        '**Not this cover** rejects a wrong guess.',
      ]],
      ['p', 'A receiving Mac shows the same covers but hides these buttons. Change them on the owner’s Mac.'],
    ],
  },
  {
    id: 'post-page',
    section: 'content',
    title: 'A post page',
    keywords: ['post', 'video', 'tiktok', 'instagram', 'caption', 'comments', 'notes', 'platform'],
    body: [
      ['p', 'Open **Content**, then click a post. The same post on several platforms is one page.'],
      ['steps', [
        'The header shows the cover, the caption and links to open the post on each platform.',
        '**By platform** has one row per upload. Platforms are never added together.',
        '**Since it was posted** and **Every capture** show how the post grew. See “The post trend”.',
        '**Around the same time** shows what else was happening. It shows timing only; it does not say what caused a change.',
        '**Top comments** and **Notes** come last.',
      ]],
    ],
  },
  {
    id: 'post-trend',
    section: 'content',
    title: 'The post trend',
    keywords: ['trend', 'chart', 'graph', 'captures', 'over time', 'views', 'likes', 'since it was posted'],
    body: [
      ['p', '**Since it was posted** draws one chart for each upload. Each dot is one real capture of that post, so the line follows the post from its first reading to its latest.'],
      ['p', 'Choose Views, Likes, Comments or Shares, and a range from **First 48 h** to **All**.'],
      ['p', 'A long stretch with no capture is dashed and labelled “no reading”. The line is not guessed across it.'],
      ['p', '**Every capture** lists the same readings in a table, with the change since the capture before. A missing number is a dash, never a zero.'],
    ],
  },
];
