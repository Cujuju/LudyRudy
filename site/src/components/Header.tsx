import { For } from 'solid-js';
import relay from '@/../public/relay.svg';
import wordmark from '@/../public/wordmark.svg?raw';
import { ROOMS } from '../exhibits/rooms';
import { STUDIES } from '../exhibits/studies';
import { LINKS } from '../links';

const DIRECTORY = 'directory';

export function Brand() {
  // Inlined so the wordmark takes the theme's text colour.
  // oxlint-disable-next-line solid/no-innerhtml
  return <span class="brand"><img src={relay} alt="" width="30" height="30" /><span class="wordmark" innerHTML={wordmark} /></span>;
}

export function Header() {
  let directory!: HTMLElement;
  return (
    <header class="site-header">
      <a href="#top" aria-label="LudyRudy, top of page"><Brand /></a>
      <nav aria-label="Site">
        <button type="button" popovertarget={DIRECTORY}>Directory</button>
        <a href="#install">Install</a>
        <a href={LINKS.repo}>GitHub</a>
      </nav>
      <nav ref={directory} id={DIRECTORY} popover aria-label="Directory" onClick={() => directory.hidePopover()}>
        <For each={[...ROOMS, ...STUDIES]}>{(work) => <a href={`#${work.id}`}>{work.title}</a>}</For>
      </nav>
    </header>
  );
}
