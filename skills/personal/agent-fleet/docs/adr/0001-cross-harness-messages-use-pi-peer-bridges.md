# Automated Pi/Claude messages use pi-peer through bridges

For automated messaging between Pi and Claude Code, peer messages must retain their sender label and carry none of the user's authority. We use pi-peer for this transport and give each participating Claude session a bridge: a long-lived process registered as a pi-peer endpoint that spools inbound messages and wakes its owner. This decision does not require a bridge for fleets using other messaging channels or a manual relay.

## Considered Options

- **Typing messages into another session**: the text arrives as if the human typed it, so a peer could launder authority, and replies can collide with the user's typing. An expired waiter can receive the fixed nudge `Check your pi-peer bridge.`: it carries no payload, and the message itself stays in the spool.
- **Writing to Claude's messaging socket from pi**: its wire protocol and sender verification are undocumented, so pi would depend on internals that can change without notice.
- **Relaxing pi-peer to accept one-shot senders**: removes the protocol's only sender-liveness check, and replies to a Claude session would still need somewhere to land, which is most of a bridge anyway.
