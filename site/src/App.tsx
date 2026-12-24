import { For } from 'solid-js';
import { Installation } from './art/Installation';
import { Brand, Header } from './components/Header';
import { Install } from './components/Install';
import { RoomView, StudyView } from './components/RoomView';
import { ROOMS } from './exhibits/rooms';
import { STUDIES } from './exhibits/studies';
import { LINKS } from './links';
import { applyTheme } from './theme';

export function App() {
  applyTheme();
  return (
    <>
      <Header />
      <main id="top">
        <section class="hero">
          <Installation />
          <div class="hero-copy">
            <h1>Cloud storage, mounted.</h1>
            <p>LudyRudy is a desktop app for rclone on Windows, macOS and Linux. Open remote storage as a drive, encrypt it, browse it and move files without the command line.</p>
            <div class="hero-actions">
              <a class="button primary" href={LINKS.releases}>Download for Windows</a>
              <a class="button" href={LINKS.build}>Build for macOS or Linux</a>
            </div>
          </div>
        </section>
        <For each={ROOMS}>{(room) => <RoomView room={room} />}</For>
        <section class="cabinet" aria-label="More features">
          <For each={STUDIES}>{(study) => <StudyView study={study} />}</For>
        </section>
        <Install />
      </main>
      <footer class="site-footer">
        <Brand />
        <p>Free and open source under the <a href={LINKS.license}>MIT license</a>. Built on <a href={LINKS.rclone}>rclone</a>. Provider marks belong to their owners. See the <a href={LINKS.iconCredits}>icon credits</a>.</p>
        <nav aria-label="Project"><a href={LINKS.repo}>GitHub</a><a href={LINKS.releases}>Releases</a><a href={LINKS.issues}>Issues</a></nav>
      </footer>
    </>
  );
}
