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
  gcLog = "${home}/Library/Logs/nix-gc.log";
  darwinOutsideTests = pkgs.stdenv.hostPlatform.isDarwin && builtins.getEnv "DOTFILES_NO_LAUNCHD" == "";
in
{
  # A herdr-core daemon started over SSH runs in the Background session, and so
  # does every terminal it spawns: none of them can reach the login keychain or
  # pinentry, so GPG signing and `docker login` fail. Starting it at GUI login
  # keeps it in the Aqua session.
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
