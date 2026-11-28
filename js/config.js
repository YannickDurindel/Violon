// Deployment switches. Edit here, not in the feature code. This is the ONLY place
// where the flag is defined; everything else reads it through CONFIG / the helpers below.
export const CONFIG = {
  // Scores whose rights are reserved (pop/film arrangements by third parties) or whose
  // licence is unverified are shown for personal use only. Set to false to ship a build
  // that lists only free scores (public domain / CC BY-SA) — required before commercial
  // distribution unless you hold the rights. See docs/LICENSES.md.
  showRestrictedScores: true,
  repoUrl: "https://github.com/YannickDurindel/Violon",
};

/** True when the build only lists freely redistributable scores. */
export const isCommercialBuild = () => !CONFIG.showRestrictedScores;

/** Is this repertoire entry allowed to appear in lists for the current build? */
export function isListable(piece) {
  return CONFIG.showRestrictedScores || piece.license !== "restricted";
}

/** Entries that carry an attribution duty (CC BY-SA) in the current build. */
export const needsAttribution = piece => piece.rights === "cc-by-sa";
