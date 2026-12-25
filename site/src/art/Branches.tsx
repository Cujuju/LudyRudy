import { createSignal, For } from 'solid-js';
import { threadColor } from '../theme';
import { createTween } from './motion';
import { lerp, ThreadCanvas, type Scene } from './ThreadCanvas';

/** Sample remote: files in each subfolder. */
const FOLDERS = [
  { name: 'Photos', groups: [18, 26, 14] },
  { name: 'Documents', groups: [9, 12] },
  { name: 'Music', groups: [16, 8, 11] },
  { name: 'Projects', groups: [7, 13, 10] },
];
const REMOTE = 'gdrive';
const total = (counts: number[]) => counts.reduce((sum, count) => sum + count, 0);
const TOTAL = total(FOLDERS.flatMap(({ groups }) => groups));
const BRANCHES = FOLDERS.map((folder, index) => {
  const before = total(FOLDERS.slice(0, index).flatMap(({ groups }) => groups));
  const files = total(folder.groups);
  return { ...folder, before, files, center: (before + files / 2) / TOTAL };
});

const FOLDER_X = 0.34;
const GROUP_X = 0.66;
const MARGIN = 14;
const LIT = 0.85;
const DIM = 0.16;
const FILE_DOT = 1.6;

/** A remote as a tree of threads: root, folders, subfolders, files. */
export function Branches() {
  const [open, setOpen] = createSignal(0);
  const glow = FOLDERS.map((_, index) => createTween(() => (open() === index ? LIT : DIM)));

  function draw({ ctx, width, height }: Scene) {
    const right = width - MARGIN;
    const yAt = (position: number) => lerp(MARGIN, height - MARGIN, position);
    const branch = (fromX: number, fromY: number, toX: number, toY: number) => {
      const bend = lerp(fromX, toX, 0.5);
      ctx.moveTo(fromX, fromY);
      ctx.bezierCurveTo(bend, fromY, bend, toY, toX, toY);
    };
    BRANCHES.forEach((folder, index) => {
      let file = folder.before;
      const folderY = yAt(folder.center);
      ctx.globalAlpha = glow[index]!();
      for (const files of folder.groups) {
        const groupY = yAt((file + files / 2) / TOTAL);
        for (let i = 0; i < files; i++, file++) {
          const fileY = yAt((file + 0.5) / TOTAL);
          // A hair apart at each joint, so the bundle reads as many threads.
          const nudge = i - files / 2;
          ctx.strokeStyle = ctx.fillStyle = threadColor(file / TOTAL);
          ctx.beginPath();
          branch(MARGIN, height / 2 + nudge * 0.4, width * FOLDER_X, folderY + nudge * 0.9);
          branch(width * FOLDER_X, folderY + nudge * 0.9, width * GROUP_X, groupY + nudge * 0.7);
          branch(width * GROUP_X, groupY + nudge * 0.7, right, fileY);
          ctx.stroke();
          ctx.beginPath();
          ctx.arc(right, fileY, FILE_DOT, 0, Math.PI * 2);
          ctx.fill();
        }
      }
    });
  }

  return (
    <figure class="branches">
      <div class="branches-wall">
        <ThreadCanvas label="A remote drawn as a tree, from its root to its folders and files." draw={draw} />
        <For each={BRANCHES}>{(folder, index) => (
          <button type="button" aria-pressed={open() === index()} onClick={() => setOpen(index())}
            style={{ left: `${FOLDER_X * 100}%`, top: `${folder.center * 100}%` }}>{folder.name}</button>
        )}</For>
      </div>
      <figcaption aria-live="polite">{REMOTE}:{BRANCHES[open()]!.name}, {BRANCHES[open()]!.files} files in this sample remote</figcaption>
    </figure>
  );
}
