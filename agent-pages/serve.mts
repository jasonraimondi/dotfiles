import { eaPage } from './ea/server.mts';
import { adoptSessions, grillPage } from './grill/server.mts';
import { laterPage } from './later/server.mts';
import { serve } from './server.mts';
import { slackPage } from './slack/server.mts';

// The client asks this way whether the code loads, before it stops the server that runs.
if (process.argv[2] === '--check') process.exit();

adoptSessions();
// The grill page is mounted at the root, so it takes whatever no other page does.
await serve([eaPage, slackPage, laterPage, grillPage]);
