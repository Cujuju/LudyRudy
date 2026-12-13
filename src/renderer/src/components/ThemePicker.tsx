import { For, Show, type JSX } from 'solid-js';
import { ArrowLeftRight, Check, Cloud, HardDrive, LockKeyhole, Monitor, Moon, Sun } from 'lucide-solid';
import { resolveTheme, SYSTEM_THEME, THEMES, themeTokens } from '@shared/themes';
import type { AppStore } from '../store';
import { Toggle } from './ui';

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

function Preview() {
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

export function ThemePicker(props: { store: AppStore }) {
  const choice = () => props.store.settings().general.theme;
  const current = () => resolveTheme(choice(), props.store.prefersDark());
  const select = (theme: string) => void props.store.updateGeneral({ theme });
  return (
    <div class="theme-grid">
      <PreferencesHero>
        <div>
          <span class="row">
            <Show when={current().scheme === 'dark'} fallback={<><Sun size={16} /> Light theme</>}><Moon size={16} /> Dark theme</Show>
          </span>
          <strong>{current().label}</strong>
        </div>
        <Preview />
      </PreferencesHero>
      <div class="row system-choice"><Monitor size={16} />
        <Toggle label="Follow system appearance" checked={choice() === SYSTEM_THEME}
          onChange={(system) => select(system ? SYSTEM_THEME : current().id)} />
      </div>
      <For each={THEMES}>{(theme) => (
        <button type="button" class="theme-card" aria-pressed={choice() === theme.id} onClick={() => select(theme.id)}>
          <span class="theme-scope sampler" style={themeTokens(theme)}><i /><i /><i /><i /></span>
          {theme.label}
          <Show when={choice() === theme.id}><Check size={17} /></Show>
        </button>
      )}</For>
    </div>
  );
}
