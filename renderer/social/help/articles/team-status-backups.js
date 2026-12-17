// help/articles/team-status-backups.js — Help articles: Team & sync, Status & fixes,
// Backups & moving Macs.
export const articles = [
  {
    id: 'as-of-strip',
    section: 'team',
    title: 'The “As of” line',
    keywords: ['as of', 'capture', 'sweep', 'strip', 'received', 'stale', 'relay', 'waiting', 'old data', 'owner'],
    body: [
      ['p', 'On a receiving Mac a thin line at the top says **As of** followed by the name of whoever runs the collector Mac. It means these numbers were collected on the collector Mac and copied here.'],
      ['p', 'Other lines you may see:'],
      ['steps', [
        '**Waiting for the first data from** the owner’s Mac: nothing has arrived yet.',
        '**No new data from** the owner’s Mac, with a date: nothing has arrived for more than a week.',
        '**Team relay is asleep** or **Couldn’t reach the team relay**: the copy cannot travel right now. Open **Status**.',
      ]],
    ],
  },
  {
    id: 'editing-hidden',
    section: 'team',
    title: 'Why can’t I edit on this Mac?',
    keywords: ['read only', 'hidden', 'edit', 'buttons missing', 'receiving', 'reader', 'viewer', 'writer', 'pins'],
    body: [
      ['p', 'A receiving Mac shows the numbers but does not change them. The buttons that edit releases, covers and pitches are hidden, not greyed out.'],
      ['p', 'The reason is simple: the owner’s Mac publishes the team’s numbers, and the next copy would overwrite any change made here.'],
      ['p', 'Your own pins, Journal, goals, tasks and reports work normally on every Mac. A manager can still run streaming captures from **Connections**.'],
      ['p', 'To change something else, make the change on the owner’s Mac.'],
    ],
  },
  {
    id: 'share-numbers',
    section: 'team',
    title: 'Share numbers with the team',
    keywords: ['sync', 'share', 'publish', 'check now', 'team', 'settings', 'send', 'evidence writer', 'relay', 'capture', 'sweep', 'lock', 'manager'],
    body: [
      ['p', 'Sharing is one switch. Open **Settings**, then **Team**, then **Sync between Macs**.'],
      ['steps', [
        'On the owner’s Mac, **Share numbers with the team** publishes the numbers after each sweep.',
        'On every other Mac, the switch receives a copy every 30 minutes.',
        '**Publish now** sends at once. **Check now** looks for a new copy at once.',
      ]],
      ['p', 'Only the owner’s Mac publishes. It is marked **Evidence writer** in **Settings** › **Team**.'],
      ['p', 'Streaming captures are different: any manager’s Mac can run one from **Connections**, one person per service at a time. While someone uses the Spotify login, Spotify is locked for everyone else. Everyone receives everyone’s captures.'],
    ],
  },
  {
    id: 'status-rows-1',
    section: 'status',
    title: 'Status: captures, schedule and team sync',
    keywords: ['status', 'everything working', 'dots', 'fix', 'captures', 'schedule', 'team sync', 'check again'],
    body: [
      ['p', 'Status is one line per area, a dot, and at most one fix button. **Check again** re-reads them.'],
      ['steps', [
        '**Captures & sign-ins**: one logo per account. Fix: **Open Connections**.',
        '**Schedule**: when this Mac collects by itself. Fix: **Change times**.',
        '**Team sync**: the arrow between the two Macs and when it last moved. Fix: **Publish now** on the owner’s Mac, **Check now** on a receiving Mac, or **Set up**.',
      ]],
      ['p', 'A dash with ⓘ means it could not be read. It never counts as working.'],
    ],
  },
  {
    id: 'status-rows-2',
    section: 'status',
    title: 'Status: Sheets, backups, disk and updates',
    keywords: ['google sheets', 'backup', 'disk', 'space', 'update', 'version', 'restart', 'storage'],
    body: [
      ['steps', [
        '**Google Sheets**: the daily copy in your sheet. Fix: **Sync now**, or **Reconnect** when the last update failed.',
        '**Backups**: a copy of your data, kept on this Mac. Fix: **Back up now**. **Restore…** opens the list.',
        '**Disk**: free space on this Mac. Amber under 20 GB, red under 5 GB. Fix: **Show storage**.',
        '**App version**: updates download by themselves. Fix: **Check**, or **Restart to update** when one is ready. Nothing is lost.',
      ]],
    ],
  },
  {
    id: 'backups-restore',
    section: 'backups',
    title: 'Backups and Restore',
    keywords: ['backup', 'restore', 'nightly', 'copy', 'undo', 'recover', 'lost data', '14'],
    body: [
      ['p', 'Every night a copy of all your data is saved on this Mac, and the newest 14 are kept. A copy is also made before an update that changes the database.'],
      ['steps', [
        'Open **Status** and find **Backups**. **Back up now** makes a copy right away.',
        'Choose **Restore…** and pick a copy by its date.',
        'Press **Restore this copy**. Fanmetrics restarts.',
      ]],
      ['p', 'Restoring replaces everything on this Mac with that copy. A copy of how things are now is saved first.'],
    ],
  },
  {
    id: 'move-workspace',
    section: 'backups',
    title: 'Moving to another Mac',
    keywords: ['move', 'new mac', 'export workspace', 'import workspace', 'transfer', 'migrate', 'zip'],
    body: [
      ['p', 'Open **Settings**, then **Data & backups**.'],
      ['steps', [
        'On the old Mac, choose **Export workspace…**. It saves one zip file with your settings and data, without passwords or keys.',
        'Copy the zip to the new Mac.',
        'On the new Mac, choose **Import workspace…** and pick the zip. The app restarts.',
        'Enter your API keys again. They are not in the zip.',
      ]],
      ['p', 'An imported workspace shows the moment of the export until the Mac syncs again.'],
    ],
  },
];
