// help/articles/safety-net.js — Help articles for 1.8.3: the "Use the team’s
// data" prompt, Spotify "All time" capture, and the sync safety net (the sync
// dot and team pauses, the size check, Undo of a team update, Sync details).
//
// Labels in **bold** are quoted exactly from the screens (status-adapter.js,
// the 1.8.3 safety-net screens) and electron/v2/sync/sync-words.js.
export const articles = [
  {
    id: 'team-data-hold',
    section: 'team',
    title: 'The “Use the team’s data” prompt',
    keywords: ['hold', 'held', 'use the team’s data', 'team data', 'replace', 'own changes', 'kept', 'prompt', 'manager', 'streaming', 'capture', 'sync'],
    body: [
      ['p', 'When this Mac has its own changes to numbers the team shares, it keeps them. The team’s updates for those numbers then wait. **Status** shows a card such as “Team data held” and names what is held.'],
      ['p', 'It can appear after this Mac stopped sending for the team, after changes made while away, or after joining a new team.'],
      ['steps', [
        'Read the held card on **Status**.',
        'Press **Use the team’s data** (or **Use the new team’s data**).',
        'Confirm when asked. The held changes are replaced with the team’s data. A copy of this Mac’s data is saved first. Without that copy, nothing is replaced.',
      ]],
      ['p', 'Since 1.8.3, streaming captures on a manager’s Mac no longer bring this prompt back after every sweep.'],
    ],
  },
  {
    id: 'spotify-all-time',
    section: 'connections',
    title: 'Capturing Spotify “All time” streams',
    keywords: ['spotify', 'all time', 'lifetime', 'total streams', 'songs', 'catalog', 'time filter', 'capture', '28 days'],
    body: [
      ['p', 'Spotify shows song streams for one time range at a time. Only the “All time” range gives each song’s lifetime streams. Other ranges, like the last 28 days, never fill the lifetime number.'],
      ['steps', [
        'Open **Connections** and press **Capture** on Spotify.',
        'In the capture window, open Music › Songs and scroll to the bottom so the whole catalog loads.',
        'Switch the time filter to “All time” and let the list reload.',
        'Finish the steps, then press **Finish & import**.',
      ]],
      ['p', 'Both views are kept: the shorter range and the lifetime totals.'],
    ],
  },
  {
    id: 'sync-dot',
    section: 'status',
    title: 'The team sync dot and team pauses',
    keywords: ['sync dot', 'dot', 'badge', 'account', 'team sync', 'paused', 'off switch', 'pause', 'update needed', 'captures paused', 'sharing paused'],
    body: [
      ['p', 'On a Mac in a team, a small dot on your account button shows how sharing is going. Open the account menu to read it, then press **Open Status**.'],
      ['steps', [
        '**Team sync: working**: all is well.',
        '**Team sync: needs a look** or **Team sync: not working**: a card on **Status** explains what to do.',
        '**Team sync: paused by the team owner**: the card **Sharing paused** appears. Nothing is sent or received until the owner turns it back on.',
        '**Team sync: paused until this Mac is updated**: the card **Update needed** offers **Update app**.',
      ]],
      ['p', 'The owner can also pause streaming captures. **Captures paused** then shows on **Status**. Your numbers on this Mac stay safe and unchanged during any pause.'],
    ],
  },
  {
    id: 'size-check',
    section: 'status',
    title: 'When a team update would remove a lot',
    keywords: ['size check', 'shrink', 'smaller', 'removed', 'held back', 'set aside', 'keep', 'share anyway', 'warning', 'safety'],
    body: [
      ['p', 'Before numbers travel between Macs, Fanmetrics checks their size. By default a big drop is let through, and a card on **Status** says so.'],
      ['steps', [
        'The team’s update removed a lot but was used: press **Looks right**, or **Undo this update…** to go back to the copy saved before it.',
        'This Mac’s own numbers got much smaller and were shared anyway: check them before sharing again.',
        'An update didn’t check out after saving, so it wasn’t kept: press **Check now**.',
      ]],
      ['p', 'If the team switched the check to hold back, a smaller update waits for **Keep this Mac’s numbers** or **Use the team’s update…**, and smaller numbers here wait for **Share anyway…**. The limits are in “The size check’s defaults”.'],
    ],
  },
  {
    id: 'size-check-defaults',
    section: 'status',
    title: 'The size check’s defaults',
    keywords: ['size check', 'defaults', 'limits', 'threshold', 'warn', 'hold back', 'stricter', 'rows', 'percent', 'safety switches'],
    body: [
      ['p', 'By default the size check only warns: a smaller team update is still used, and this Mac’s smaller numbers are still shared. The team can switch it to hold them back instead. **Team safety switches** under **Sync details** shows which is on.'],
      ['p', 'A drop counts as big when any one of these is true:'],
      ['steps', [
        'All history together loses at least 10% and at least 50 rows.',
        'One day-by-day history table loses at least 5% and at least 20 rows.',
        'Any one history table loses at least 25% and at least 20 rows.',
        'Everything goes to zero from 10 or more rows.',
        'In the team’s shared data, more than half the artists are left with no rows.',
      ]],
    ],
  },
  {
    id: 'undo-team-update',
    section: 'backups',
    title: 'Undo a team update',
    keywords: ['undo', 'team update', 'before team update', 'restore', 'removed', 'set aside', 'use them now', 'backup', '10'],
    body: [
      ['p', 'Before this Mac takes in a team update, it saves a copy of its data. These copies show as **Before team update** in **Backups**. The newest 10 are kept.'],
      ['p', 'If an update removed a lot, **Status** says so. Press **Looks right** if it is fine. Otherwise:'],
      ['steps', [
        'Press **Undo this update…**. It names the copy and its time.',
        'Press **Undo and restart**. This Mac goes back to that copy and Fanmetrics restarts.',
        'The undone update stays set aside. To take it later, press **Use them now…** then **Use them now**.',
      ]],
    ],
  },
  {
    id: 'sync-details',
    section: 'status',
    title: 'Sync details, the daily count check and diagnostics',
    keywords: ['sync details', 'debug', 'diagnostics', 'report', 'count check', 'cross-check', 'compare', 'team comparison', 'safety switches', 'send to the team owner', 'advanced'],
    body: [
      ['p', 'Open **Settings** › **Advanced** › **Sync details** to see what sharing is doing on this Mac. It only reads.'],
      ['p', 'Once a day this Mac compares its row counts with the team’s. If some differ, **Status** shows a card. Press **Compare again**, or **Check now** under **Team comparison**. It can take up to two minutes.'],
      ['p', '**Team safety switches** shows what the owner set. They can only make sharing more careful, never less.'],
      ['steps', [
        'Under **Diagnostics for the team owner**, add a note if you like.',
        'Press **Save to Desktop**, or **Send to the team owner** if the owner allows it.',
      ]],
      ['p', 'The file never includes your data file, passwords or keys. Only its name is shown.'],
    ],
  },
];
