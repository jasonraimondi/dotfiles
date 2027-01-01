{
  description = "macOS dotfiles, linked into $HOME by Home Manager";

  inputs = {
    # The unstable channel, because the stable one trails Homebrew by months
    # for the command-line tools in nix/packages.nix.
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    home-manager = {
      url = "github:nix-community/home-manager";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    prezto = {
      url = "git+https://github.com/sorin-ionescu/prezto?submodules=1";
      flake = false;
    };
    dracula-vim = {
      url = "github:dracula/vim";
      flake = false;
    };
  };

  outputs =
    {
      nixpkgs,
      home-manager,
      ...
    }@inputs:
    let
      unfreePackages = [
        "appcleaner"
        "jetbrains-toolbox"
        "linear"
        "ngrok"
        "obsidian"
        "postman"
        "slack"
        "vscode"
      ];

      # The username, home directory and checkout path differ per machine and
      # this repository is public, so they are read from the environment
      # instead of being committed. Evaluation therefore needs --impure, which
      # setup-home.sh passes.
      homeWith =
        modules:
        home-manager.lib.homeManagerConfiguration {
          pkgs = import nixpkgs {
            system = builtins.currentSystem;
            config.allowUnfreePredicate = pkg: builtins.elem (nixpkgs.lib.getName pkg) unfreePackages;
          };
          extraSpecialArgs = {
            inherit inputs;
            checkout = builtins.getEnv "DOTFILES_HOME";
            agentPages = "${builtins.getEnv "HOME"}/Code/jason/agent-pages";
          };
          modules = [
            {
              home.username = builtins.getEnv "USER";
              home.homeDirectory = builtins.getEnv "HOME";
              home.stateVersion = "26.05";
            }
          ]
          ++ modules;
        };

      # Each profile is the server layer plus, for desktop, the workstation
      # layer under nix/desktop/.
      serverPackages = [ ./nix/packages.nix ];
      desktopPackages = serverPackages ++ [ ./nix/desktop/packages.nix ];
      serverHome = [
        ./nix/links.nix
        ./nix/skills.nix
      ];
      desktopHome = serverHome ++ [
        ./nix/desktop/links.nix
        ./nix/desktop/agy.nix
        ./nix/desktop/skills.nix
        ./nix/launchd.nix
      ];

      desktop = homeWith (desktopPackages ++ desktopHome);
    in
    {
      homeConfigurations = {
        inherit desktop;
        default = desktop;
        server = homeWith (serverPackages ++ serverHome);
        # Activating a generation with no files removes every link the previous
        # generation created. The packages stay installed.
        unlinked = homeWith desktopPackages;
        server-unlinked = homeWith serverPackages;
      };
    };
}
