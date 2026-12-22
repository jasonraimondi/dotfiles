import { join } from 'node:path';
import { briefRows } from '../ea/server.mts';
import { grillRows } from '../grill/server.mts';
import { sendAsset, sendJson, sendText } from '../http.mts';
import type { Page } from '../server.mts';

export type InboxRow = {
  page: 'Brief' | 'Grill';
  title: string;
  href: string;
  drafts: number;
  open: number;
  uncollected: number;
  oldestAt: number;
};

function rows(base: string) {
  return [...briefRows(base), ...grillRows(base)]
    .map((row) => ({ ...row, section: row.drafts ? 0 : row.open ? 1 : 2 }))
    .sort((a, b) => a.section - b.section || a.oldestAt - b.oldestAt);
}

export const inboxPage: Page = {
  name: 'Inbox',
  mount: 'inbox/',
  localOnly: [],
  waiting: () => 0,
  related: () => [],
  async handle({ req, res, path, site }) {
    if (req.method === 'GET') {
      if (path === '') return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
      if (path === 'api/rows') return sendJson(res, rows(site.base));
      if (path === 'events') return site.tabs.open(req, res, 'inbox');
    }
    sendText(res, 404, 'not found');
  },
};
