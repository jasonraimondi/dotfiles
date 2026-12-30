{
  config,
  lib,
  pkgs,
  checkout,
  ...
}:
let
  home = config.home.homeDirectory;
  log = "${home}/Library/Logs/herdr-core-serve.log";
  notebookLog = "${home}/Library/Logs/notebook-sync.log";
  gcLog = "${home}/Library/Logs/nix-gc.log";
  darwinOutsideTests = pkgs.stdenv.hostPlatform.isDarwin && builtins.getEnv "DOTFILES_NO_LAUNCHD" == "";
in
{
  # A herdr-core daemon started over SSH runs in the Background session, and so
  # does every terminal it spawns: none of them can reach the login keychain or
  # pinentry, so GPG signing and `docker login` fail. Starting it at GUI login
  # keeps it in the Aqua session.
  #
  # Every program the core starts without a shell inherits this PATH, because
  # `serve` does not read the login shell's.
  #
  # Tests activate into throwaway homes, but the launchd domain is per user, so
  # loading the agent there would collide with, or replace, the real one.
  launchd.agents.herdr-core-serve = lib.mkIf darwinOutsideTests {
    enable = true;
    config = {
      ProgramArguments = [
        "${home}/.local/bin/herdr-core"
        "serve"
      ];
      EnvironmentVariables.PATH = "${home}/.local/share/mise/shims:${home}/.local/bin:${home}/.nix-profile/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:${home}/Library/pnpm/bin";
      LimitLoadToSessionType = "Aqua";
      RunAtLoad = true;
      KeepAlive = false;
      ProcessType = "Interactive";
      StandardOutPath = log;
      StandardErrorPath = log;
    };
  };

  # Apps opened from the Dock or Finder get launchd's environment, not a shell's,
  # so the private exports have to be copied into it at login.
  launchd.agents.launchd-env-sync = lib.mkIf darwinOutsideTests {
    enable = true;
    config = {
      ProgramArguments = [ "${checkout}/bin/launchd-env-sync" ];
      LimitLoadToSessionType = "Aqua";
      RunAtLoad = true;
      KeepAlive = false;
    };
  };

  # The notebook's location is private, so it comes from the launchd environment
  # that launchd-env-sync fills in.
  launchd.agents.notebook-sync = lib.mkIf darwinOutsideTests {
    enable = true;
    config = {
      ProgramArguments = [
        "/bin/zsh"
        "-c"
        ''[[ -n $AI_NOTEBOOK_PATH ]] || exit 0; exec "$AI_NOTEBOOK_PATH/scripts/notebook-sync.sh"''
      ];
      EnvironmentVariables.PATH = "/opt/homebrew/bin:/usr/local/bin:${home}/.local/bin:/usr/bin:/bin";
      LimitLoadToSessionType = "Aqua";
      StartInterval = 300;
      ProcessType = "Background";
      StandardOutPath = notebookLog;
      StandardErrorPath = notebookLog;
    };
  };

  # Every rebuild leaves its predecessor in the Nix store, and nothing else
  # removes them.
  launchd.agents.nix-gc = lib.mkIf darwinOutsideTests {
    enable = true;
    config = {
      ProgramArguments = [
        "/nix/var/nix/profiles/default/bin/nix-collect-garbage"
        "--delete-older-than"
        "14d"
      ];
      StartCalendarInterval = [
        {
          Weekday = 1;
          Hour = 12;
          Minute = 0;
        }
      ];
      ProcessType = "Background";
      StandardOutPath = gcLog;
      StandardErrorPath = gcLog;
    };
  };
}
