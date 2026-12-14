# bin/secret resolves each key for that one command, so no secret sits in the shell.
linear()     { local key; key="$(secret LINEAR_API_KEY)" || return; LINEAR_API_KEY="$key" command linear "$@"; }
sentry-cli() { local key; key="$(secret SENTRY_AUTH_TOKEN)" || return; SENTRY_AUTH_TOKEN="$key" command sentry-cli "$@"; }
sentry()     { local key; key="$(secret SENTRY_AUTH_TOKEN)" || return; SENTRY_AUTH_TOKEN="$key" command sentry "$@"; }
