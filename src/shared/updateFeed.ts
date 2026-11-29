// Where updates are published and how they are signed; shared by the app and scripts/release.mts.
// Erasable TypeScript only: Node runs the release script directly.

/** GitHub releases on the source repo carry the update files. */
export const UPDATE_REPO = 'Cujuju/LudyRudy';

/** Binds signatures to LudyRudy, so signatures made for another app never verify here. */
export const UPDATE_SIGNATURE_CONTEXT = 'ludyrudy-update-v1';

/** Settings → Updates choices; verified against @cujuju/electron-updates in src/main/updater.ts. */
export const UPDATE_CHANNELS = ['stable', 'nightly'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];
