// help/figures.js — the guide's bundled figures, keyed by name.
//
// Articles never carry markup: a body block ['figure', key] looks the key up
// here. Every figure is first-party SVG drawn from theme tokens (so it follows
// Daylight, Dusk and Midnight and prints cleanly), with an accessible name. No
// text in a figure comes from data. Type stays at 13 viewBox units or more, so
// it never renders under 12px at the figure's 560px-plus width.

const svgOpen = (vb, label) => `<svg class="hlp-svg" viewBox="${vb}" role="img" aria-label="${label}" xmlns="http://www.w3.org/2000/svg">`;

// A numbered badge: the number in the diagram matches the numbered step.
const badge = (n, x, y) => `<g class="hlp-badge"><circle cx="${x}" cy="${y}" r="11"/><text x="${x}" y="${y + 4.5}" text-anchor="middle">${n}</text></g>`;

const TODAY_BOARD = `${svgOpen('0 0 640 300', 'A sketch of the Today page with five numbered parts')}
  <rect class="hlp-f-panel" x="1" y="1" width="638" height="298" rx="12"/>
  <rect class="hlp-f-side" x="1" y="1" width="150" height="298" rx="12"/>
  <rect class="hlp-f-chip hlp-f-on" x="14" y="16" width="124" height="30" rx="8"/>
  <text class="hlp-t" x="26" y="36">Artist</text>
  <text class="hlp-t2" x="26" y="74">Today</text>
  <text class="hlp-t2" x="26" y="98">Audience</text>
  <text class="hlp-t2" x="26" y="122">Releases</text>
  <text class="hlp-t2" x="26" y="146">Content</text>
  <text class="hlp-t2" x="26" y="170">Reports</text>
  ${badge(1, 142, 18)}
  <rect class="hlp-f-card" x="170" y="16" width="136" height="50" rx="8"/>
  <text class="hlp-t" x="182" y="38">3 unusual</text>
  <text class="hlp-t2" x="182" y="56">moves</text>
  <rect class="hlp-f-card" x="316" y="16" width="136" height="50" rx="8"/>
  <text class="hlp-t" x="328" y="38">1 thing</text>
  <text class="hlp-t2" x="328" y="56">missing</text>
  <rect class="hlp-f-card" x="462" y="16" width="162" height="50" rx="8"/>
  <text class="hlp-t" x="474" y="38">2 captures</text>
  <text class="hlp-t2" x="474" y="56">to do</text>
  ${badge(2, 614, 18)}
  <rect class="hlp-f-card" x="170" y="80" width="222" height="80" rx="8"/>
  <text class="hlp-t" x="184" y="104">Needs you</text>
  <rect class="hlp-f-bar" x="184" y="118" width="190" height="8" rx="4"/>
  <rect class="hlp-f-bar" x="184" y="134" width="140" height="8" rx="4"/>
  <rect class="hlp-f-card" x="402" y="80" width="222" height="80" rx="8"/>
  <text class="hlp-t" x="416" y="104">What changed</text>
  <rect class="hlp-f-bar" x="416" y="118" width="190" height="8" rx="4"/>
  <rect class="hlp-f-bar" x="416" y="134" width="150" height="8" rx="4"/>
  ${badge(3, 382, 88)}
  <rect class="hlp-f-card" x="170" y="176" width="146" height="110" rx="8"/>
  <text class="hlp-t2" x="184" y="200">Streams</text>
  <text class="hlp-num" x="184" y="238">12.4K</text>
  <text class="hlp-good" x="184" y="262">+1.4K</text>
  <rect class="hlp-f-card" x="326" y="176" width="146" height="110" rx="8"/>
  <text class="hlp-t2" x="340" y="200">Followers</text>
  <text class="hlp-num" x="340" y="238">≈13K</text>
  <text class="hlp-t2" x="340" y="262">rounded</text>
  <rect class="hlp-f-card" x="482" y="176" width="142" height="110" rx="8"/>
  <text class="hlp-t2" x="496" y="200">Saves</text>
  <text class="hlp-num" x="496" y="238">—</text>
  <text class="hlp-t2" x="496" y="262">no data yet</text>
  ${badge(4, 306, 184)}
  ${badge(5, 614, 184)}
</svg>`;

const TWO_MACS = `${svgOpen('0 0 640 190', 'The owner’s Mac runs the sweeps and sends its numbers to a receiving Mac. Either Mac can run streaming captures, and captures travel both ways.')}
  <rect class="hlp-f-card" x="20" y="20" width="250" height="150" rx="12"/>
  <text class="hlp-t" x="40" y="54">Owner’s Mac</text>
  <text class="hlp-t2" x="40" y="84">Runs the social sweeps</text>
  <text class="hlp-t2" x="40" y="108">Publishes the numbers</text>
  <text class="hlp-t2" x="40" y="132">Captures streaming</text>
  <rect class="hlp-f-card" x="370" y="20" width="250" height="150" rx="12"/>
  <text class="hlp-t" x="390" y="54">Receiving Mac</text>
  <text class="hlp-t2" x="390" y="84">Shows the same screens</text>
  <text class="hlp-t2" x="390" y="108">Social numbers read-only</text>
  <text class="hlp-t2" x="390" y="132">Captures streaming (managers)</text>
  <path class="hlp-f-arrow" d="M282 80 H352"/>
  <path class="hlp-f-arrow" d="M340 68 L354 80 L340 92"/>
  <text class="hlp-t2" x="290" y="62">numbers</text>
  <path class="hlp-f-arrow" d="M284 126 H354"/>
  <path class="hlp-f-arrow" d="M342 114 L356 126 L342 138"/>
  <path class="hlp-f-arrow" d="M296 114 L282 126 L296 138"/>
  <text class="hlp-t2" x="290" y="160">captures</text>
</svg>`;

export const FIGURES = Object.freeze({
  'today-board': { html: TODAY_BOARD, caption: 'An example with made-up numbers. Each number matches a step below.' },
  'two-macs': { html: TWO_MACS, caption: 'Both Macs show the same numbers once the copy arrives. Streaming captures travel both ways.' },
});

/** The figure for a block key, or '' when the key is unknown (never throws). */
export function figureHtml(key) {
  const f = FIGURES[key];
  if (!f) return '';
  return `<figure class="hlp-fig">${f.html}<figcaption>${f.caption}</figcaption></figure>`;
}
