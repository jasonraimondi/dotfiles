{
  lib,
  pkgs,
  checkout,
  ...
}:
let
  file = path: lib.escapeShellArg "${checkout}/${path}";
  lastSteps = [
    "installPackages"
    "copyApps"
    "onFilesChange"
    "setupLaunchAgents"
    "reloadSystemd"
  ];
in
{
  # agy replaces its settings file on every save and keeps private state in it,
  # like the paths of trusted folders, so a link into the checkout would break
  # or publish them. The tracked settings are merged into its file instead.
  #
  # Last, because a file that cannot be merged stops the run, and every step
  # after it would be skipped.
  home.activation.agySettings = lib.hm.dag.entryAfter lastSteps ''
    mergeAgySettings() {
      local settings="$HOME/.gemini/antigravity-cli/settings.json"
      local rules="''${XDG_STATE_HOME:-$HOME/.local/state}/dotfiles/agy-rules.json"
      local from="$settings" previous="$rules" merged tmp
      [[ -e "$from" ]] || from=/dev/null
      [[ -e "$previous" ]] || previous=/dev/null
      merged="$(${pkgs.jq}/bin/jq -n --arg home "$HOME" --arg notebook "''${AI_NOTEBOOK_PATH:-}" \
        --arg dotfiles ${lib.escapeShellArg checkout} \
        --slurpfile local "$from" --slurpfile previous "$previous" \
        --slurpfile managed ${file "agy/settings.json"} \
        --slurpfile claude ${file "claude/settings.json"} \
        -f ${file "agy/merge-settings.jq"})" || {
        echo "agy settings were not merged; fix the file jq names, or $settings if it names none, and re-run" >&2
        return 1
      }
      mkdir -p "''${settings%/*}" "''${rules%/*}"
      # mktemp makes the file 0600, and a rename in one directory is atomic.
      tmp="$(mktemp "$settings.XXXXXX")"
      ${pkgs.jq}/bin/jq .settings <<< "$merged" > "$tmp"
      mv -f "$tmp" "$settings"
      ${pkgs.jq}/bin/jq .rules <<< "$merged" > "$rules"
    }
    run mergeAgySettings
  '';
}
