{ lib, pkgs, ... }:
{
  home.packages =
    with pkgs;
    [
      # Shell & utilities
      atuin
      asciinema
      overmind

      # Dev tools
      agent-browser
      fdupes
      mkcert
      ngrok
      nmap
      codex
      docker-compose
      ssm-session-manager-plugin
      stripe-cli
      trufflehog
      usage

      # Media
      ffmpeg
      imagemagick
      jhead
      librsvg
      exiftool
      gifsicle
      tesseract

      # CLI utilities
      fastfetch
      # immich-go and stripe-cli each ship a stray bin/cmd beside their real
      # program, and two packages may not provide the same file.
      (lib.lowPrio immich-go)
      rclone
      yt-dlp
    ]
    ++ lib.optionals stdenv.hostPlatform.isDarwin [
      dockutil
      mas
      switchaudio-osx
      vim-darwin

      # Apps, copied into ~/Applications/Home Manager Apps
      appcleaner
      ice-bar
      inkscape
      iterm2
      jetbrains-toolbox
      keepingyouawake
      linear
      obsidian
      openscad-unstable
      postman
      qlmarkdown
      rectangle
      slack
      stats
      syncthing-macos
      telegram-desktop
      thaw
      vscode
      zed-editor
      zoom-us

      # Fonts, linked into ~/Library/Fonts/HomeManager
      go-font
      lato
      nerd-fonts.caskaydia-cove
      nerd-fonts.fira-mono
      nerd-fonts.jetbrains-mono
      nerd-fonts.victor-mono
      # The unfiltered package is the whole Google Fonts collection.
      (google-fonts.override { fonts = [ "BadScript" ]; })
    ];
}
