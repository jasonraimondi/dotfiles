import { eaPage } from './ea/server.mts';
import { adoptSessions, grillPage } from './grill/server.mts';
import { inboxPage } from './inbox/server.mts';
import { serve } from './server.mts';

adoptSessions();
// The grill page is mounted at the root, so it takes whatever no other page does.
await serve([inboxPage, eaPage, grillPage], inboxPage);
