// help/articles/getting-started.js — Help articles, section "Getting started".
// Body markup (see help/markup.js): ['h', text] · ['p', text] · ['steps', [text…]] ·
// ['figure', key]. Inline: **Button name** quotes a label that exists in the UI.
export const articles = [
  {
    id: 'what-it-is',
    section: 'getting-started',
    title: 'What Fanmetrics is',
    keywords: ['about', 'overview', 'start', 'read only', 'numbers', 'dash'],
    body: [
      ['p', 'Fanmetrics collects the numbers from your artists’ accounts and shows them in one place: audience, releases, posts and reports.'],
      ['p', 'It only reads. It never posts, follows or changes anything on a platform.'],
      ['p', 'A dash means the number has not been collected yet. It is never a zero. A number marked ≈ is rounded by the platform, like “13K” followers.'],
      ['p', 'Events, such as a playlist add, sit next to the numbers. They show timing only; they do not prove that one caused the other.'],
    ],
  },
  {
    id: 'sidebar',
    section: 'getting-started',
    title: 'The sidebar',
    keywords: ['navigation', 'menu', 'pages', 'shortcuts', 'search', 'command k'],
    body: [
      ['p', 'The sidebar is the map. The top five rows are **Today**, **Audience**, **Releases**, **Content** and **Reports**. Press ⌘1 to ⌘5 to jump to them.'],
      ['p', 'At the bottom are **Connections** (on any Mac that captures), **Status** and **Settings**.'],
      ['p', 'Press ⌘K to search. Type a page, an artist, a release or a post, then press Return.'],
      ['p', 'Press ⌘? at any time to open this guide.'],
    ],
  },
  {
    id: 'switch-artist',
    section: 'getting-started',
    title: 'Switching artists',
    keywords: ['artist', 'switcher', 'roster', 'change artist', 'all artists'],
    body: [
      ['p', 'Every page shows one artist at a time. The artist switcher is at the top of the sidebar.'],
      ['steps', [
        'Click the artist’s name at the top of the sidebar.',
        'Pick another artist from the list. **All artists** opens the Roster, the list of every artist.',
        'The page you are on now shows that artist.',
      ]],
      ['p', 'Faster: press ⌘K and type “Switch to” and the artist’s name.'],
    ],
  },
  {
    id: 'two-macs',
    section: 'getting-started',
    title: 'The owner’s Mac and the rest of the team',
    keywords: ['mac mini', 'writer', 'reader', 'receive', 'capture', 'sweep', 'two macs', 'team', 'boss', 'owner', 'manager', 'lock'],
    body: [
      ['figure', 'two-macs'],
      ['p', 'The owner’s Mac runs the social sweeps. It signs in to each social platform, collects the numbers and publishes them to the team.'],
      ['p', 'Any manager’s Mac can run streaming captures from **Connections**, one person per service at a time. Everyone receives everyone’s captures.'],
      ['p', 'Every other Mac receives the owner’s numbers and shows the same screens, read-only. The buttons that change releases and covers are hidden there.'],
      ['p', 'Open **Status** to see when the last copy was sent or received.'],
    ],
  },
];
