import { createUniqueId } from 'solid-js';

export function DriveArt(props: { encrypted?: boolean; mounted: boolean }) {
  const id = createUniqueId();
  return (
    <svg class="drive-art" viewBox="0 0 80 70" aria-hidden="true">
      <defs>
        <linearGradient id={id} x2="0" y2="1">
          <stop stop-color={!props.mounted ? 'var(--color-text-secondary)' : props.encrypted ? 'var(--color-green)' : 'var(--color-accent-light)'} />
          <stop offset="1" stop-color="var(--color-surface-input)" />
        </linearGradient>
        <linearGradient id={id + 'face'} x2="0" y2="1">
          <stop stop-color="var(--color-border-strong)" />
          <stop offset="1" stop-color="var(--color-background)" />
        </linearGradient>
      </defs>
      <path d="M4 43 14 14Q16 8 23 8H57Q64 8 66 14L76 43Z" fill={`url(#${id})`} stroke="var(--color-text-secondary)" />
      <rect x="4" y="36" width="72" height="24" rx="8" fill={`url(#${id}face)`} stroke="var(--color-text-secondary)" stroke-width="2" />
      <path d="M16 48H41" stroke="var(--color-background)" stroke-width="4" stroke-linecap="round" />
      <circle cx="62" cy="48" r="3" fill={props.mounted ? 'var(--color-green)' : 'var(--color-text-secondary)'} />
      <path d="M32 23h16" stroke="var(--color-text)" opacity=".6" stroke-width="2.5" stroke-linecap="round" />
    </svg>
  );
}

export function HostArt() {
  const id = createUniqueId();
  return (
    <svg viewBox="0 0 120 88" aria-hidden="true">
      <defs><linearGradient id={id} x2="1" y2="1">
        <stop stop-color="var(--color-accent-light)" />
        <stop offset=".5" stop-color="var(--color-surface-input)" />
        <stop offset="1" stop-color="var(--color-background)" />
      </linearGradient></defs>
      <rect x="11" y="5" width="98" height="67" rx="6" fill="var(--color-background)" stroke="currentColor" stroke-width="2" />
      <rect x="15" y="9" width="90" height="58" rx="3" fill={`url(#${id})`} />
      <path d="M15 57Q37 20 60 39T105 32V54Q79 70 56 52T15 65Z" fill="var(--color-accent-light)" opacity=".32" />
      <path d="M15 45Q31 74 60 48T105 38V52Q92 74 65 57T15 62Z" fill="var(--color-green)" opacity=".38" />
      <path d="M2 72H118Q117 79 108 79H12Q3 79 2 72" fill="currentColor" />
    </svg>
  );
}
