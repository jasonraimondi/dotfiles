{
  config,
  lib,
  pkgs,
  checkout,
  agentPages,
  ...
}:
let
  targets = [
    ".claude/skills"
    ".agents/skills"
  ];

  skillsIn =
    directory:
    builtins.attrNames (lib.filterAttrs (_: type: type == "directory") (builtins.readDir directory));

  # Skills written or synced in this repository link straight to the checkout,
  # so an edit is live. The checkout is listed rather than the flake source so
  # that a new skill is linked before it is staged in git.
  liveIn =
    directory:
    lib.genAttrs (skillsIn directory) (
      name: config.lib.file.mkOutOfStoreSymlink "${directory}/${name}"
    );
  live = package: removeAttrs (liveIn "${checkout}/skills/${package}") frozen;

  # The copies here are frozen and serve only the tests of agent-pages/. The
  # live ones are in the checkout of the agent pages.
  frozen = [
    "ea"
    "ea-page"
    "grill-page"
  ];
  agentPagesSkills = "${agentPages}/skills/personal";

  # Third-party skills are copied into the Nix store with their invocation
  # policy applied there, which leaves the tracked SKILL.md files untouched.
  #   disable  user-invoked only
  #   auto     the model may invoke it
  withPolicy =
    policy: package:
    let
      source = ../skills + "/${package}";
      patched = pkgs.runCommand "skills-${package}" { } ''
        cp -R ${source} $out
        chmod -R u+w $out
        for skill in $out/*/SKILL.md; do
          awk -v policy=${policy} -f ${./skill-invocation-policy.awk} "$skill" > "$skill.patched"
          mv "$skill.patched" "$skill"
        done
      '';
    in
    lib.genAttrs (skillsIn source) (name: "${patched}/${name}");

  packages = map live config.dotfiles.liveSkillPackages ++ [
    (lib.optionalAttrs (builtins.pathExists agentPagesSkills) (liveIn agentPagesSkills))
    (withPolicy "disable" "vendor")
    (withPolicy "auto" "vendor-auto")
  ];

  linkInto =
    target: lib.mapAttrs' (name: source: lib.nameValuePair "${target}/${name}" { inherit source; });
in
{
  # nix/desktop/skills.nix adds the work package to these.
  options.dotfiles.liveSkillPackages = lib.mkOption {
    type = lib.types.listOf lib.types.str;
    description = "Packages under skills/ linked live into the checkout.";
  };

  config.dotfiles.liveSkillPackages = [
    "personal"
    "tooling"
    "vendor-mattpocock"
  ];

  # mkMerge, not //, so that a skill name present in two packages is a
  # conflicting definition and fails the build instead of one silently winning.
  config.home.file = lib.mkMerge (lib.concatMap (target: map (linkInto target) packages) targets);
}
