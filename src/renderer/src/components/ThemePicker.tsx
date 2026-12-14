import { For, Show, type JSX } from 'solid-js';
import { Activity, ArrowLeftRight, Check, Cloud, HardDrive, LockKeyhole, Monitor, Moon, PanelLeft, Sun } from 'lucide-solid';
import { SIDEBAR_ICON_STYLES, type SidebarIconStyle } from '@shared/settings';
import { resolveTheme, SYSTEM_THEME, THEMES, themeTokens, type Theme } from '@shared/themes';
import type { AppStore } from '../store';
import { Progress, Toggle } from './ui';

const contours = Array.from({ length: 39 }, (_, i) => ({
  path: `M-50 ${105 + i*5} C160 ${335 - i*3} 263 ${218 - i*10} 387 ${92 - i*2.8} S670 ${-175 + i*9} 820 ${60 + i*4.3}`,
  opacity: .08 + (1 - Math.abs(i - 19) / 20) * .32,
}));

export function PreferencesHero(props: { children: JSX.Element }) {
  return (
    <div class="preferences-hero panel">
      <svg viewBox="0 0 750 202" preserveAspectRatio="none" aria-hidden="true" fill="none" stroke="currentColor">
        <For each={contours}>{(line) => <path d={line.path} opacity={line.opacity} />}</For>
      </svg>
      {props.children}
    </div>
  );
}

function DriveBayPreview() {
  return (
    <div class="theme-window" aria-hidden="true">
      <div class="row"><i /><i /><i /> LudyRudy</div>
      <b>Active drive bay</b>
      <For each={['Studio', 'Private']}>{(name, index) => (
        <div class="row panel"><HardDrive size={20} />{name}<hr />
          <Show when={index()} fallback={<ArrowLeftRight size={14} />}><LockKeyhole size={14} /></Show>
          <hr /><Cloud size={16} />{index() ? 'vault' : 'work'}
        </div>
      )}</For>
    </div>
  );
}

const transfers = [
  { name: 'Photos.zip', speed: '8.4 MiB/s', fraction: 0.72 },
  { name: 'Studio.mov', speed: '3.2 MiB/s', fraction: 0.36 },
];
const SIDEBAR_ICON_LABELS: Record<SidebarIconStyle, string> = {
  glass: 'Frosted glass', relay: 'Relay', 'neon-ink': 'Neon and ink', tiles: 'Tiles',
};
const swatches = ['green', 'amber', 'red', 'redLight', 'accent', 'accentLight', 'text', 'secondary', 'muted', 'borderStrong'] as const;

function ThemePreview(props: { theme: Theme }) {
  return (
    <div class="theme-scope theme-preview" style={themeTokens(props.theme)} aria-hidden="true">
      <div class="row theme-heading">
        <strong>Transfers</strong>
        <span class="transfer-pill"><Activity size={13} />{transfers.length} active</span>
      </div>
      <div class="theme-transfers">
        <For each={transfers}>{(file) => (
          <div class="theme-transfer">
            <div class="ledger-heading">
              <strong class="path">{file.name}</strong>
              <span class="numeric">{file.speed}</span>
            </div>
            <Progress label={file.name} value={file.fraction} total={1} />
          </div>
        )}</For>
      </div>
      <div class="theme-palette">
        <For each={swatches}>{(key) => <span style={{ background: props.theme.palette[key] }} />}</For>
      </div>
      <div class="ledger-heading theme-name">
        <strong>{props.theme.label}</strong>
        <Check size={16} />
      </div>
    </div>
  );
}

export function ThemePicker(props: { store: AppStore }) {
  const choice = () => props.store.settings().general.theme;
  const current = () => resolveTheme(choice(), props.store.prefersDark());
  const select = (theme: string) => void props.store.updateGeneral({ theme });
  const icons = () => props.store.settings().general.sidebarIcons;
  return (
    <div class="theme-grid">
      <PreferencesHero>
        <div>
          <span class="row">
            <Show when={current().scheme === 'dark'} fallback={<><Sun size={16} /> Light theme</>}><Moon size={16} /> Dark theme</Show>
          </span>
          <strong>{current().label}</strong>
        </div>
        <DriveBayPreview />
      </PreferencesHero>
      <div class="row system-choice"><Monitor size={16} />
        <Toggle label="Follow system appearance" checked={choice() === SYSTEM_THEME}
          onChange={(system) => select(system ? SYSTEM_THEME : current().id)} />
      </div>
      <div class="row system-choice"><PanelLeft size={16} />
        Sidebar icons
        <div class="segmented" role="radiogroup" aria-label="Sidebar icons">
          <For each={SIDEBAR_ICON_STYLES}>{(style) => (
            <button type="button" role="radio" aria-checked={icons() === style} aria-pressed={icons() === style}
              onClick={() => void props.store.updateGeneral({ sidebarIcons: style })}>{SIDEBAR_ICON_LABELS[style]}</button>
          )}</For>
        </div>
      </div>
      <div class="theme-options" role="radiogroup" aria-label="Theme">
        <For each={THEMES}>{(theme) => (
          <div class="theme-card">
            <input type="radio" name="theme" value={theme.id} aria-label={theme.label}
              checked={choice() === theme.id}
              onClick={(event) => {
                // Only a confirmed settings update should move the checkmark.
                event.preventDefault();
                if (choice() !== theme.id) select(theme.id);
              }}
              onKeyDown={(event) => { if (event.key === 'Enter') event.currentTarget.click(); }} />
            <ThemePreview theme={theme} />
          </div>
        )}</For>
      </div>
    </div>
  );
}
