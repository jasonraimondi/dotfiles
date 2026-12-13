# References, not secrets: op run swaps in the values for one command, behind Touch ID.
export OP_SECRETS_ACCOUNT='raimondi.1password.com'
export LINEAR_API_KEY='op://Private/dotfiles/LINEAR_API_KEY'
export SENTRY_AUTH_TOKEN='op://Private/dotfiles/SENTRY_AUTH_TOKEN'
export SLACK_BOT_TOKEN='op://Private/dotfiles/SLACK_BOT_TOKEN'
export SLACK_SUMMARIZE_CHANNEL_ID='op://Private/dotfiles/SLACK_SUMMARIZE_CHANNEL_ID'
export SLACK_DESTINATION_CHANNEL_ID='op://Private/dotfiles/SLACK_DESTINATION_CHANNEL_ID'
export DD_APP_KEY='op://Private/dotfiles/DD_APP_KEY'
export KAGI_API_KEY='op://Private/dotfiles/KAGI_API_KEY'
export TYPESAFE_API_KEY='op://Private/dotfiles/TYPESAFE_API_KEY'
export MYSQL_READONLY_PASSWORD='op://Private/dotfiles/MYSQL_READONLY_PASSWORD'

linear()     { op run --account "$OP_SECRETS_ACCOUNT" -- linear "$@"; }
sentry-cli() { op run --account "$OP_SECRETS_ACCOUNT" -- sentry-cli "$@"; }
sentry()     { op run --account "$OP_SECRETS_ACCOUNT" -- sentry "$@"; }
pup()        { op run --account "$OP_SECRETS_ACCOUNT" -- pup "$@"; }
