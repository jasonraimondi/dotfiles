// The page that lists what the user put off on the briefs of every repository, the same from each repository.
import { join } from 'node:path';
import { putOffItems } from '../ea/server.mts';
import { sendAsset, sendJson, sendText } from '../http.mts';
import type { Page } from '../server.mts';

export const laterPage: Page = {
  name: 'Later',
  mount: 'later/',
  opensNoTenant: true,
  localOnly: [],
  // Always 0, because what he put off waits on nobody.
  waiting: () => 0,
  aside: () => putOffItems('').reduce((sum, { items }) => sum + items.length, 0),
  tenants: () => [],
  tellLive() {},
  related: () => [],
  openItems: () => [],
  async handle({ req, res, path, tenant, site }) {
    if (tenant === null) return sendText(res, 404, 'not found');
    switch (`${req.method} ${path}`) {
      case 'GET ':
        return sendAsset(res, 'html', join(import.meta.dirname, 'page.html'));
      case 'GET api/view':
        return sendJson(res, { groups: putOffItems(site.root) });
      default:
        return sendText(res, 404, 'not found');
    }
  },
};
