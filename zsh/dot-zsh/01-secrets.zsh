# op run resolves each 1Password reference for that one command, behind Touch ID, so no secret sits in the shell.
linear()     { LINEAR_API_KEY='op://Private/dotfiles/LINEAR_API_KEY' op run --account raimondi.1password.com -- linear "$@"; }
sentry-cli() { SENTRY_AUTH_TOKEN='op://Private/dotfiles/SENTRY_AUTH_TOKEN' op run --account raimondi.1password.com -- sentry-cli "$@"; }
sentry()     { SENTRY_AUTH_TOKEN='op://Private/dotfiles/SENTRY_AUTH_TOKEN' op run --account raimondi.1password.com -- sentry "$@"; }
