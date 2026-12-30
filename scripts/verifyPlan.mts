/** Picks the local checks a change can affect. Anything it cannot trace runs the whole suite. */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';

type Context = { root: string; changed: string[]; full: boolean };
type Step = {
  name: string;
  command: string | string[];
  prerequisite?: boolean;
  needsBuild?: boolean;
  resources?: 'light' | number;
};
type Crate = 'ludyrudy-core' | 'ludyrudy-gpui';

const CARGO = ['cargo', '+1.100.1'];
// Each cap matches its queue reservation, so concurrent checks in other checkouts are not oversubscribed.
const CARGO_JOBS = 8;
const VITEST_WORKERS = 4;
// Leaves room for the executable and flags under Windows' 32,767-character command line.
const FILE_ARGS_BUDGET = 28_000;

// No unit test, crate or app reads these.
const DOCS = /\.md$|^(?:\.github|\.claude|docs)\/|^(?:LICENSE|\.gitignore)$/;
// Linted or typechecked, but outside every test's reach.
const STATIC_ONLY = /^site\/|^(?:\.oxlintrc|\.comment-budget)\.json$/;
const JS_CONFIG = /^(?:package\.json|pnpm-lock\.yaml|pnpm-workspace\.yaml|tsconfig(?:\.\w+)?\.json|vitest\.config\.ts|electron\.vite\.config\.ts|electron-builder\.ts)$/;
const JS_ROOTS = /^(?:src|scripts|resources)\/|^appVersion(?:\.test)?\.ts$/;
const CARGO_CONFIG = /^Cargo\.(?:toml|lock)$|^crates\/[^/]+\/Cargo\.toml$/;
const CRATES = /^crates\/(?:core|desktop-gpui)\//;
const MODULE = /(?<!\.d)\.[cm]?[jt]sx?$/;
const TEST_FILE = /\.test\.[cm]?tsx?$|(?:^|\/)tests(?:\/|\.rs$)/;
const RELEASE_TOOLING = /^scripts\/(?!demo\/)/;
const CONTRACT_FOLDER = 'scripts/contract/';

// Paths loaded at runtime, which Vitest's import graph cannot see.
const RUNTIME_PATH = /(?:new URL\(|\bcreateRequire\([^()]*\)(?:\.resolve)?\(|\b(?:join|resolve)\(\s*import\.meta\.dirname\s*,)\s*(['"`])(\.{0,2}[\w./-]+)\1/g;
const RUST_PATH = /"((?:\.{1,2}\/)*[\w./-]+\.\w+)"/g;
const EMBEDS = /\binclude(?:_str|_bytes)?!|rerun-if-changed/;

function tracked(root: string, ...folders: string[]) {
  return execFileSync('git', ['-C', root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...folders], { encoding: 'utf8' })
    .split('\0').filter((file) => file && existsSync(path.join(root, file)));
}

/** Repository paths that scripts, sources or tests open by location instead of importing. */
export function runtimePaths(root: string) {
  const targets = tracked(root, 'src', 'scripts')
    // Bundled app code resolves these against out/, not the source tree.
    .filter((file) => MODULE.test(file) && (file.startsWith('scripts/') || TEST_FILE.test(file))).flatMap((file) =>
    [...readFileSync(path.join(root, file), 'utf8').matchAll(RUNTIME_PATH)]
      .map((match) => path.posix.join(path.posix.dirname(file), match[2]!)));
  // The repository root itself says nothing about which file is read.
  return new Set(targets.filter((target) => !/^\.{0,2}\/?$/.test(target)));
}

/** Files outside a crate that its build embeds, such as the renderer's icons and themes. */
export function embeddedFiles(root: string) {
  const embedded = new Map<string, Crate>();
  for (const file of tracked(root, 'crates').filter((name) => name.endsWith('.rs'))) {
    const source = readFileSync(path.join(root, file), 'utf8');
    if (!EMBEDS.test(source)) continue;
    for (const [, target] of source.matchAll(RUST_PATH)) {
      const resolved = path.posix.join(path.posix.dirname(file), target!);
      if (!resolved.startsWith('crates/')) embedded.set(resolved, file.startsWith('crates/core/') ? 'ludyrudy-core' : 'ludyrudy-gpui');
    }
  }
  return embedded;
}

function rustScope(embedded: Map<string, Crate>, changed: string[], everything: boolean): Crate[] {
  const both: Crate[] = ['ludyrudy-core', 'ludyrudy-gpui'];
  if (everything) return both;
  const crates = new Set(changed.flatMap((file): Crate[] => {
    if (DOCS.test(file)) return [];
    if (CARGO_CONFIG.test(file)) return both;
    if (file.startsWith('crates/desktop-gpui/')) return ['ludyrudy-gpui'];
    if (file.startsWith('crates/')) return both;
    const crate = embedded.get(file);
    return crate ? [crate] : [];
  }));
  // The desktop crate depends on core, so a core change can break either.
  return crates.has('ludyrudy-core') ? both : [...crates];
}

export function selection({ root, changed, full }: Context) {
  const known = (file: string) => [DOCS, STATIC_ONLY, JS_CONFIG, JS_ROOTS, CARGO_CONFIG, CRATES].some((area) => area.test(file));
  const unknown = changed.find((file) => !known(file));
  const everything = full ? '--full' : !changed.length ? 'no changes' : unknown ? `unknown input ${unknown}` : null;

  const jsInputs = changed.filter((file) => !DOCS.test(file) && !CARGO_CONFIG.test(file) && !file.startsWith('crates/'));
  const candidates = jsInputs.filter((file) => !STATIC_ONLY.test(file));
  const loaded = runtimePaths(root);
  function fullJsReason() {
    if (everything) return everything;
    for (const file of candidates) {
      if (!existsSync(path.join(root, file))) return `removed ${file}`;
      if (JS_CONFIG.test(file)) return `tool config ${file}`;
      if (!MODULE.test(file)) return `data file ${file}`;
      if ([...loaded].some((target) => file === target || file.startsWith(`${target}/`))) return `loaded by path ${file}`;
    }
    return candidates.join(' ').length > FILE_ARGS_BUDGET ? `${candidates.length} changed files` : null;
  }

  const fullJs = fullJsReason();
  const embedded = embeddedFiles(root);
  const crates = rustScope(embedded, changed, Boolean(everything));
  return {
    // Smoke runs start the real app, so only a change to what ships in that app needs them.
    smokeNative: Boolean(everything) || changed.some((file) => !TEST_FILE.test(file) && !DOCS.test(file)
      && (file.startsWith('crates/') || CARGO_CONFIG.test(file) || embedded.has(file))),
    smokeElectron: Boolean(everything) || candidates.some((file) => !TEST_FILE.test(file) && !RELEASE_TOOLING.test(file)),
    staticJs: Boolean(everything) || jsInputs.length > 0,
    fullJs,
    related: candidates,
    crates,
  };
}

function vitest(name: string, args: string[]): Step {
  return {
    name,
    command: [process.execPath, 'node_modules/vitest/vitest.mjs', ...args, `--exclude=${CONTRACT_FOLDER}**`, `--maxWorkers=${VITEST_WORKERS}`],
  };
}

function rustSteps(crates: Crate[], smoke: boolean): Step[] {
  if (!crates.length) return [];
  const packages = crates.length > 1 ? ['--workspace'] : crates.flatMap((crate) => ['-p', crate]);
  const build = ['--locked', '--jobs', String(CARGO_JOBS)];
  const test = [...CARGO, 'test', ...packages, ...build, '--', `--test-threads=${CARGO_JOBS}`].join(' ');
  const run = [...CARGO, 'run', '-p', 'ludyrudy-gpui', '--release', ...build, '--', '--smoke'].join(' ');
  return [
    { name: 'rust format', command: [...CARGO, 'fmt', '--all', '--', '--check'], resources: 'light' },
    { name: 'clippy', prerequisite: true, resources: CARGO_JOBS, command: [...CARGO, 'clippy', ...packages, '--all-targets', ...build, '--', '-D', 'warnings'] },
    // Cargo locks its target directory, so parallel steps would hold queue capacity while blocked.
    { name: smoke ? 'rust tests and smoke' : 'rust tests', needsBuild: true, resources: CARGO_JOBS, command: smoke ? `${test} && ${run}` : test },
  ];
}

function relatedArgs(files: string[]) {
  // `related` accepts zero tests, which would hide a changed test file that lost its cases.
  const strict = files.some((file) => TEST_FILE.test(file) && !file.startsWith(CONTRACT_FOLDER));
  return ['related', '--run', ...(strict ? ['--passWithNoTests=false'] : []), ...files.map((file) => `./${file}`)];
}

export default function checks(context: Context) {
  const { staticJs, fullJs, related, crates, smokeNative, smokeElectron } = selection(context);
  const steps: Step[] = [
    ...(staticJs ? [{ name: 'lint', command: 'pnpm run lint' }, { name: 'typecheck', command: 'pnpm run typecheck' }] : []),
    ...(fullJs ? [vitest('test', ['run'])]
      : related.length ? [vitest('affected tests', relatedArgs(related))] : []),
    ...rustSteps(crates, smokeNative),
    ...(smokeElectron ? [{ name: 'smoke electron', command: 'pnpm run smoke:electron' }] : []),
  ];
  // The runner rejects an empty plan, and a documentation change has nothing else to check.
  if (!steps.length) steps.push({ name: 'whitespace', command: ['git', 'diff', '--check', 'HEAD'], resources: 'light' });
  const js = fullJs ? `all Vitest files (${fullJs})` : related.length ? `tests related to ${related.length} files` : 'no Vitest files';
  return { steps, summary: `${js} · ${crates.length ? crates.join(' + ') : 'no crates'}` };
}
