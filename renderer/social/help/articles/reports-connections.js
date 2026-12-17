// help/articles/reports-connections.js — Help articles: Reports & meetings, Connections.
export const articles = [
  {
    id: 'present-mode',
    section: 'reports',
    title: 'Present mode',
    keywords: ['present', 'meeting', 'slides', 'monday', 'full screen', 'rehearse', 'speaker sheet', 'projector'],
    body: [
      ['p', '**Present this week** turns the week into full-screen slides for a meeting. You find it at the top of Today and on Reports.'],
      ['steps', [
        'Press → or Space for the next slide, and ← to go back.',
        'Press B to blank the screen, and Esc to bring it back.',
        'Press L to switch between **Lit room** and **Dark room**.',
        'Press ? to see every key. Press Esc, or choose **Exit**, to leave.',
      ]],
    ],
  },
  {
    id: 'one-page-summary',
    section: 'reports',
    title: 'The one-page summary',
    keywords: ['report', 'pdf', 'export', 'weekly', 'summary', 'send', 'one page', 'excel'],
    body: [
      ['steps', [
        'Open **Reports** in the sidebar.',
        'Choose the **Weekly** template.',
        'Turn on **One-page summary**.',
        'Choose **Export PDF** and pick where to save it.',
      ]],
      ['p', 'The PDF is exactly the one page you see on screen. The **Period** menu changes the dates it covers, and periods end on the artist’s newest capture, not on today.'],
      ['p', 'Other templates: **Last 30 days**, **Last 90 days**, **Release recap** and **Pitching recap**.'],
    ],
  },
  {
    id: 'capture-window',
    section: 'connections',
    title: 'Capturing with the capture window',
    keywords: ['capture', 'sign in', 'spotify for artists', 'apple', 'walkthrough', 'finish', 'import', 'steps'],
    body: [
      ['p', 'Some numbers can only be read while you are signed in. You collect them in the capture window. It only reads; nothing is submitted or changed.'],
      ['steps', [
        'Open **Connections**. A tile marked due shows a **Capture** button. Press it.',
        'The capture window opens. Sign in if it asks you to.',
        'Follow the numbered steps. **Show steps** on Connections previews them.',
        'At the end press **Finish & import**. Closing the window without it saves nothing.',
      ]],
    ],
  },
  {
    id: 'due-and-stopped',
    section: 'connections',
    title: 'What “due”, “sign-in” and “stopped” mean',
    keywords: ['due', 'overdue', 'stopped', 'sign-in', 'sign in', 'broken', 'dot', 'amber', 'red', 'fine'],
    body: [
      ['p', '**Due** means it has been longer than usual since that account was read. The numbers are old. Nothing is broken. Capture it and the tile clears.'],
      ['p', '**Needs sign-in** means a sign-in has expired. Press **Sign in** and sign in again.'],
      ['p', '“Stopped” means nothing has been collected for a long time. Status turns red and says “An account has stopped collecting”. Open **Connections** and follow the steps on that tile.'],
      ['p', 'A hollow dot means not scheduled, so nothing is expected from it.'],
    ],
  },
];
