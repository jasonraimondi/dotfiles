import { join } from 'node:path';
import { briefRows } from '../ea/server.mts';
import { grillRows } from '../grill/server.mts';
import { sendAsset, sendJson, sendText } from '../http.mts';
import type { Page } from '../server.mts';

export type InboxRow = {
  page: 'Brief' | 'Grill';
  title: string;
  /** The name of the tenant, for an Inbox that shows more than one. */
  tenant?: string;
  href: string;
  drafts: number;
  open: number;
  uncollected: number;
  oldestAt: number;
};

function rows(root: string, tenant: string | null) {
  return [...briefRows(root, tenant), ...grillRows(root, tenant)]
    .map((row) => ({
      ...row,
      tenant: tenant === null ? row.tenant : undefined,
      section: row.drafts ? 0 : row.open ? 1 : 2,
    }))
    .sort((a, b) => a.section - b.section || a.oldestAt - b.oldestAt);
}

export const inboxPage: Page = {
  name: 'Inbox',
  mount: 'inbox/',
  localOnly: [],
  waiting: () => 0,
  tenants: () => [],
  related: () => [],
  async handle({ req, res, path, tenant, site }) {
    if (req.method === 'GET') {
      if (path === '') return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
      if (path === 'api/rows') return sendJson(res, rows(site.root, tenant));
      if (path === 'events') return site.tabs.open(req, res, 'inbox');
    }
    sendText(res, 404, 'not found');
  },
};
