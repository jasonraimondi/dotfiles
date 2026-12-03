# Cross-harness fleets

A fleet is cross-harness when its sessions run different agent programs. A different model does not by itself require a different harness or messaging channel.

1. **Choose a reply path per peer.** Use a messaging channel only if the coordinator and that peer can both send and receive on it. Check each endpoint and how a completed reply reaches the coordinator before dispatch. A one-way prompt or a shared host is not proof of two-way messaging.
2. **Use compatible addresses.** Give each peer the exact return address and reply method it can use. For example, a Pi session with pi-peer can reach a Claude Code session through an active Pi/Claude bridge at its `pi:` address. Claude Code's native `uds:` address is not interchangeable with it. Rediscover addresses after a restart.
3. **Relay when needed.** If the channel, bridge, or reply controls aren't available, use the [manual relay](manual-rig.md) for that peer. Keep briefs, results, and trust decisions separate, even if the user carries all three between sessions.

Use the [Pi](pi.md) and [Claude Code](claude.md) references for each harness's native messaging. Their setup instructions apply regardless of which host opened the sessions.
