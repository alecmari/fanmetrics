// help/index.js — the guide: its sections, in order, and every article.
//
// One article = { id, section, title, keywords, body } (see help/markup.js).
// The order of SECTIONS is the order of the written guide and its PDF.
import { articles as gettingStarted } from './articles/getting-started.js';
import { articles as todayAudience } from './articles/today-audience.js';
import { articles as releasesContent } from './articles/releases-content.js';
import { articles as reportsConnections } from './articles/reports-connections.js';
import { articles as teamStatusBackups } from './articles/team-status-backups.js';
import { articles as safetyNet } from './articles/safety-net.js';

export const SECTIONS = Object.freeze([
  Object.freeze({ id: 'getting-started', label: 'Getting started' }),
  Object.freeze({ id: 'today', label: 'Today' }),
  Object.freeze({ id: 'audience', label: 'Audience' }),
  Object.freeze({ id: 'releases', label: 'Releases' }),
  Object.freeze({ id: 'content', label: 'Content' }),
  Object.freeze({ id: 'reports', label: 'Reports & meetings' }),
  Object.freeze({ id: 'connections', label: 'Connections' }),
  Object.freeze({ id: 'team', label: 'Team & sync' }),
  Object.freeze({ id: 'status', label: 'Status & fixes' }),
  Object.freeze({ id: 'backups', label: 'Backups & moving Macs' }),
]);

const ALL = [
  ...gettingStarted, ...todayAudience, ...releasesContent, ...reportsConnections, ...teamStatusBackups,
  ...safetyNet,
];

// Guide order: by section, then the order written.
export const ARTICLES = Object.freeze(
  SECTIONS.flatMap((s) => ALL.filter((a) => a.section === s.id)).map((a) => Object.freeze(a)),
);

export function articleById(id) { return ARTICLES.find((a) => a.id === id) || null; }
export function sectionById(id) { return SECTIONS.find((s) => s.id === id) || null; }
export function articlesIn(sectionId) { return ARTICLES.filter((a) => a.section === sectionId); }
