{
  config,
  lib,
  pkgs,
  agentPages,
  ...
}:
let
  attentionHook = "${agentPages}/claude/hooks/agent-pages-attention.sh";
in
{
  # Without this link the hooks in claude/settings.json do nothing.
  home.file = lib.optionalAttrs (builtins.pathExists attentionHook) {
    ".claude/hooks/agent-pages-attention.sh".source =
      config.lib.file.mkOutOfStoreSymlink attentionHook;
  };

  dotfiles.links = {
    # Whole directories: these apps replace their config file on save, which
    # would swap a file link for a regular file.
    ".config/atuin" = "config/atuin";
    ".config/mise" = "config/mise";

    ".config/herdr/config.toml" = "config/herdr/config.toml";
    ".config/herdr-app/keys.json" = "config/herdr-app/keys.json";
    ".config/herdr-app/settings.json" = "config/herdr-app/settings.json";
    ".config/herdr-app/mods/notebook" = "config/herdr-app/mods/notebook";
    ".config/zed/settings.json" = "config/zed/settings.json";
    ".config/zed/themes" = "config/zed/themes";

    ".claude/settings.json" = "claude/settings.json";
    ".claude/hooks/herdr-tab-title.sh" = "claude/hooks/herdr-tab-title.sh";
    ".claude/hooks/herdr-session-context.sh" = "claude/hooks/herdr-session-context.sh";
    ".claude/hooks/topic-page-stop.sh" = "claude/hooks/topic-page-stop.sh";
    ".gemini/config/hooks.json" = "agy/hooks.json";
    ".gemini/hooks/session-context.sh" = "agy/hooks/session-context.sh";
    ".gemini/hooks/tab-title.sh" = "agy/hooks/tab-title.sh";
    ".gemini/hooks/topic-page-stop.sh" = "agy/hooks/topic-page-stop.sh";
    ".pi/agent/settings.json" = "pi/settings.json";
    ".pi/agent/extensions" = "pi/extensions";
  }
  // lib.optionalAttrs pkgs.stdenv.hostPlatform.isDarwin {
    "Library/Spelling/LocalDictionary" = "dictionary/LocalDictionary";
    ".config/karabiner" = "config/karabiner";
  };
}
