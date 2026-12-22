import { cosPage } from './cos/server.mts';
import { grillPage } from './grill/server.mts';
import { serve } from './server.mts';

// The grill page is mounted at the root, so it takes whatever no other page does.
await serve([cosPage, grillPage]);
