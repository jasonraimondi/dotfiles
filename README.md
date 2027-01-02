```md
 _____   ____ _______ ______ _____ _      ______  _____ 
|  __ \ / __ \__   __|  ____|_   _| |    |  ____|/ ____|
| |  | | |  | | | |  | |__    | | | |    | |__  | (___  
| |  | | |  | | | |  |  __|   | | | |    |  __|  \___ \ 
| |__| | |__| | | |  | |     _| |_| |____| |____ ____) |
|_____/ \____/  |_|  |_|    |_____|______|______|_____/ 

> macOS and Linux development environment setup with modular dotfiles

agy          > antigravity cli settings and hooks
aws          > amazon is taking over the world
bin          > custom bin scripts
brew         > homebrew all the things
claude       > claude code settings and hooks
config       > for the noble apps using .config
dictionary   > extend the macos dictionary
git          > global git config and aliases
gnupg        > gpg and gpg-agent config
misc         > extras that are not linked, like obs overlays
mise         > mise for maintaining language versions
nix          > home manager modules that link everything into ~
pi           > pi settings and extensions
ruby         > ruby config
skills       > agent skills
ssh          > ssh config
tmux         > tmux config
vim          > vim configs
zprezto      > framework for Zsh 
zsh          > shell configuration 🔥🔥
```

## Quick Start

**One-liner remote install:**
```bash
/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/jasonraimondi/dotfiles/HEAD/install.sh)"
```

**Then run setup:**
```bash
cd dotfiles && bash setup.sh
```

**What this does:** Sets up a complete macOS dev environment with shell configs, applications, and tools, linked into place by Home Manager.

**On Linux:** `install.sh` is macOS only. Clone the repository and run `bash setup.sh`, which installs Nix, links the dotfiles and installs the command-line tools and mise, with no Homebrew, apps, system preferences or Dock. The steps below do the same by hand.

### Linux Bootstrap

1. **Install Nix** as a multi-user install, which `setup.sh` also uses:
   ```bash
   curl -fsSL https://nixos.org/nix/install | sh -s -- --daemon --yes
   ```
   Open a new shell so `nix` is on PATH.
2. **Flakes** need no setup. `setup-home.sh` passes `--extra-experimental-features 'nix-command flakes'`, and the first run links `config/nix/nix.conf` to `~/.config/nix/nix.conf`, which turns them on for every later `nix` command.
3. **Activate Home Manager** from the checkout:
   ```bash
   git clone https://github.com/jasonraimondi/dotfiles ~/dotfiles
   cd ~/dotfiles && bash setup-home.sh -b
   ```
   On Linux it links `bash/dot-profile` to `~/.profile` and `bash/dot-bashrc` to `~/.bashrc`, so bash and sh shells, login or not, source Nix's profile script and get `~/.nix-profile/bin` on PATH. The distribution ships its own copies of both files, and `-b` moves them to `~/.profile.hm-backup` and `~/.bashrc.hm-backup`; copy anything you want to keep into `~/.zsh/99-custom.zsh`.
4. **Install mise** into `~/.local/bin`:
   ```bash
   curl -fsSL https://mise.run | sh
   ```
5. **Switch the login shell to zsh** from the distribution, not from Nix:
   ```bash
   sudo apt install zsh     # or the distribution's package manager
   chsh -s "$(command -pv zsh)"
   ```
   Never `chsh` to a `/nix/store/...` path: the next `nix-collect-garbage` deletes it and login fails. `~/.nix-profile/bin/zsh` survives garbage collection but still fails whenever the Nix profile is broken or not yet mounted, and `chsh` refuses any path not listed in `/etc/shells`. The distribution's zsh reads the same `~/.zshrc` and `~/.zsh/`. Keep the current session open and log in from a second terminal before closing it.

## Post-Install Setup

**Configure git user (required):**
```bash
# Edit the template file with your info
vim git/dot-git-user
```

**Generate SSH key:**
```bash
ssh-keygen -t ed25519
cat ~/.ssh/id_ed25519.pub | pbcopy  # copies to clipboard
```
Add to [GitHub](https://github.com/settings/keys)

**Configure secrets (1Password):**

Secrets live in 1Password, in the `dotfiles` item of the `Agents` vault, and never sit in the shell. `bin/secret NAME` reads `op://Agents/dotfiles/NAME` through a read-only 1Password service account whose token sits in the login Keychain under `op-service-account`, so neither you nor an agent gets a Touch ID prompt. It is the only file that names 1Password: moving to another password manager means rewriting that one script.

`zsh/dot-zsh/01-secrets.zsh` wraps each CLI that needs a secret, setting the variable for that one command. Add a secret by storing it in `Agents/dotfiles` and adding a wrapper for the CLI that reads it:
```zsh
newtool() { local key; key="$(secret NEW_TOKEN)" || return; NEW_TOKEN="$key" command newtool "$@"; }
```

The agent pages read one secret by themselves: `LINEAR_READ_KEY`, with which Briefs lists your open Linear tickets for the repositories where you set Tickets to Linear in the settings of the pages. It is None until then. Make a personal API key for it in Linear under Settings, Account, Security & Access, limit it to **Read** and to the teams that the pages may show, and store it as the field `LINEAR_READ_KEY` of `Agents/dotfiles`, beside the `LINEAR_API_KEY` of the `linear` command. Then press "Check again" in the settings if they said that the key is missing. A server that was started over SSH may not reach the Keychain: run `ea-page stop`, and start it again from a terminal on the Mac.

The settings of the pages can also check the key of your own Slack app, for a repository that has Slack on. Nothing reads Slack with it yet. Store the "User OAuth Token" of the app as the field `SLACK_USER_TOKEN` of `Agents/dotfiles`, then open the settings of that repository on the pages and press "Check the key". The pages keep a key that works until the server ends or Slack is off in every repository. The app needs these User Token Scopes: `search:read.public`, `search:read.private`, `search:read.im`, `search:read.mpim`, `channels:history`, `groups:history`, `im:history`, `mpim:history`, `users:read` and `usergroups:read`.

That key can do whatever the app may do, so `deny` rules in `claude/settings.json` refuse `secret SLACK_USER_TOKEN`, `op` with that name and `op item get dotfiles` to Claude Code. They are a fence and not a wall: a script gets around them, and Pi and `agy` do not have them.

The pages can also send which of their features you use to your own OpenObserve. It is off until you turn on "Usage" in their settings. Make a token there under IAM, Ingestion Tokens, press "Copy Authorization header", and store what that copies, which begins with `Basic`, as the field `AGENT_PAGES_TELEMETRY_AUTH` of `Agents/dotfiles`. The same `deny` rules refuse that name to Claude Code.

The service account cannot open `Private`, so anything kept there still needs Touch ID through `op read --account raimondi.1password.com`.

On each new machine, copy the service account's token from 1Password into the login Keychain, then check that agents can read their keys:

```bash
token="$(op read --account raimondi.1password.com op://Private/agents-service-account/password)" \
  && security add-generic-password -U -s op-service-account -a "$USER" -w "$token"; unset token
secret KAGI_API_KEY >/dev/null && echo ok
```

Over SSH the login Keychain is locked, so run `security unlock-keychain ~/Library/Keychains/login.keychain-db` in the same terminal before the block or any `secret NAME`. Pass the token with `-w VALUE`. The bare `-w` prompt cuts what you paste at 128 characters, far short of a service account token. If the token is lost, create a new service account with `op service-account create agents --vault Agents:read_items --account raimondi.1password.com` (its vault access cannot be edited later, and the token is shown only once), save the token to `Private/agents-service-account` in the `password` field, and run the block above on every machine.

**Customize shell:**
```bash
# Private customizations (not tracked)
vim ~/.zsh/99-custom.zsh
```

## How It Works

### Symlink Management
[Home Manager](https://github.com/nix-community/home-manager) creates symlinks from `~/dotfiles/` to your home directory. `nix/links.nix` lists every link, and `setup-home.sh` builds and activates them with [Nix](https://nixos.org/), which `setup.sh` installs. The links point at this checkout, so editing a file here takes effect without a rebuild. Prezto and the vim dracula theme are flake inputs pinned in `flake.lock`.

The links were made with [GNU Stow](https://www.gnu.org/software/stow/) before Home Manager. The last commit that used Stow is [`a2c16a6`](https://github.com/jasonraimondi/dotfiles/tree/a2c16a642209ca4b39b61f94a8628fe04054461a).

### Shell Configuration
ZSH automatically sources all `*.zsh` files from `~/.zsh/` using the [Prezto](https://github.com/sorin-ionescu/prezto) framework for enhanced functionality.

### Package Management
Command-line tools are listed in `nix/packages.nix` and installed by Home Manager into `~/.nix-profile`, at the versions `flake.lock` pins, on macOS and Linux alike. Homebrew is macOS only and installs everything else through categorized Brewfiles: Requirefile (essentials), Brewfile (formulae Nix cannot take), Caskfile (GUI apps), and Macfile (Mac App Store). GUI apps and fonts that nixpkgs packages for macOS come from `nix/desktop/packages.nix` instead. CaskfileExtended (optional apps) is installed manually.

### Language Versions
[mise](https://mise.jdx.dev/) manages programming language versions defined in `config/mise/config.toml` for consistent development environments. `setup.sh` installs mise itself into `~/.local/bin` with [its own installer](https://mise.jdx.dev/installing-mise.html) when it is missing there, so Nix neither installs nor updates it.

## Manual Operations

**Update packages:**
```bash
# Install/update individual brew categories
brew bundle --file brew/Requirefile        # essentials first
brew bundle --file brew/Brewfile           # formulae Nix cannot take
brew bundle --file brew/Caskfile           # GUI apps
brew bundle --file brew/CaskfileQuicklook  # quicklook extensions
brew bundle --file brew/Macfile            # Mac App Store apps
brew bundle --file brew/CaskfileExtended   # optional apps, manual only

# Upgrade the command-line tools in nix/packages.nix
nix flake update nixpkgs && bash setup-home.sh

# Update mise
mise self-update

# Update language versions
mise install --yes && mise reshim
```

**Re-apply symlinks:**
```bash
bash setup-home.sh     # -n previews, -D removes every link, -b backs up a file in the way, -p server for a headless machine
```

**Update pinned dependencies:**
```bash
nix flake update prezto dracula-vim   # no names updates nixpkgs and home-manager too
bash setup-home.sh
```

---

**References:**
- [Home Manager manual](https://nix-community.github.io/home-manager/)
- [Brewfile: a Gemfile, but for Homebrew](https://thoughtbot.com/blog/brewfile-a-gemfile-but-for-homebrew)
- [Ascii Art Generator with **big** font](https://www.coolgenerator.com/ascii-text-generator)