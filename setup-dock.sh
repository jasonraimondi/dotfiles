#!/usr/bin/env bash

set -euo pipefail

dockutil --no-restart --remove all

# Array of application paths
applications=(
    "/System/Applications/Messages.app"
    "$HOME/Applications/Home Manager Apps/Slack.app"
    "/Applications/Discord.app"
    "/Applications/Telegram.app"
    "/Applications/Claude.app"
    "/System/Applications/Music.app"
    "$HOME/Applications/Home Manager Apps/Obsidian.app"
    # "/Applications/Things3.app"
    # "/Applications/Safari Technology Preview.app"
    # "/Applications/Microsoft Edge.app"
    "/Applications/Brave Browser.app"
    # "/Applications/Firefox Developer Edition.app"
    "/Applications/Safari.app"
    "/Applications/Sublime Merge.app"
    "/Applications/Sublime Text.app"
    "$HOME/Applications/WebStorm.app"
    "$HOME/Applications/RubyMine.app"
    "$HOME/Applications/PyCharm.app"
    "$HOME/Applications/RustRover.app"
    "$HOME/Applications/GoLand.app"
    "$HOME/Applications/DataGrip.app"
    "$HOME/Applications/Home Manager Apps/Zed.app"
    "$HOME/Applications/Home Manager Apps/Linear.app"
    "/Applications/Herdr.app"
    "/Applications/Rex.app"
    "$HOME/Applications/Home Manager Apps/iTerm2.app"
    "/Applications/Proxyman.app"
    "/Applications/Transmit.app"
    # "/Applications/Cmux.app"
    "/Applications/keymapp.app"
    "/Applications/Notion.app"
    "/Applications/Figma.app"
    "/System/Applications/System Settings.app"
)

# Loop through the array and apply dockutil
for app_path in "${applications[@]}"; do
    if [[ -e "$app_path" ]]; then
        dockutil --no-restart --add "$app_path"
    else
        echo "Application not found: $app_path"
    fi
done

# Folders
FOLDER_OPTS="--view=grid --display=folder --sort=name"

dockutil --no-restart --add ~/Downloads --replacing=Downloads --label=Downloads $FOLDER_OPTS
dockutil --no-restart --add /Applications --replacing=Applications --label=Applications --before=Downloads $FOLDER_OPTS
dockutil --no-restart --add ~/Pictures/screenshots --replacing=Screenshots --label=Screenshots --before=Downloads $FOLDER_OPTS

# Restart dock
killall Dock
