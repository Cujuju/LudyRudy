import { For, Show } from 'solid-js';
import { LINKS } from '../links';

const PLATFORMS = [
  { name: 'Windows', get: 'Download the installer', href: LINKS.releases, driver: 'WinFsp', driverHref: LINKS.winfsp },
  { name: 'macOS', get: 'Build from source', href: LINKS.build, driver: 'FUSE-T', driverHref: LINKS.fuseT },
  { name: 'Linux', get: 'Build from source', href: LINKS.build, driver: 'FUSE 3' },
];
const STEPS = ['Add a remote', 'Wrap it in a vault, if you want encryption', 'Mount it as a drive, or open it in the Browser'];

export function Install() {
  return (
    <section class="install" id="install" aria-labelledby="install-title">
      <h2 id="install-title">Install</h2>
      <ul class="platforms">
        <For each={PLATFORMS}>{(platform) => (
          <li>
            <h3>{platform.name}</h3>
            <a href={platform.href}>{platform.get}</a>
            <p>To mount drives, add <Show when={platform.driverHref} fallback={platform.driver}>{(href) => <a href={href()}>{platform.driver}</a>}</Show>.</p>
          </li>
        )}</For>
      </ul>
      <div class="first-run">
        <h3>First launch</h3>
        <ol><For each={STEPS}>{(step) => <li>{step}</li>}</For></ol>
        <p>A setup guide in the app walks you through it.</p>
      </div>
    </section>
  );
}
