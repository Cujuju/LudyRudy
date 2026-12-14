import { For, Show } from 'solid-js';
import { ArrowLeftRight, ChevronLeft, ChevronRight, FolderOpen, HardDrive, LayoutDashboard, ScrollText, Settings } from 'lucide-solid';
import { shortModifier } from '../lib/platform';

const NAVIGATION = [
  { group: 'Storage', items: [
    { label: 'Dashboard', icon: LayoutDashboard },
    { label: 'Storage', icon: HardDrive },
    { label: 'Browser', icon: FolderOpen },
    { label: 'Transfers', icon: ArrowLeftRight },
  ] },
  { group: 'System', items: [
    { label: 'Logs', icon: ScrollText },
    { label: 'Settings', icon: Settings },
  ] },
] as const;

type NavItem = typeof NAVIGATION[number]['items'][number];
export type Page = NavItem['label'];

const NAV_ICON_SIZE = 20;
const TOGGLE_ICON_SIZE = 12;

export function Sidebar(props: {
  page: Page; collapsed: boolean; mounts: number; jobs: number;
  navigate: (page: Page) => void; toggle: () => void;
}) {
  const count = (page: Page) => page === 'Storage' ? props.mounts : page === 'Transfers' ? props.jobs : 0;
  const toggleLabel = () => `${props.collapsed ? 'Expand' : 'Collapse'} sidebar (${shortModifier}B)`;
  return (
    <nav class="sidebar" classList={{ collapsed: props.collapsed }} aria-label="Main navigation">
      <For each={NAVIGATION}>{(group, index) => (
        <>
          <Show when={index() > 0}><div class="sidebar-divider" role="separator" /></Show>
          <Show when={!props.collapsed}><div class="sidebar-group">{group.group}</div></Show>
          <For each={group.items as readonly NavItem[]}>{(item) => (
            <button type="button" class="nav-btn" aria-label={item.label}
              title={props.collapsed ? `${item.label}${count(item.label) ? ` (${count(item.label)} active)` : ''}` : undefined}
              aria-current={props.page === item.label ? 'page' : undefined} onClick={() => props.navigate(item.label)} onDblClick={() => props.toggle()}>
              <item.icon size={NAV_ICON_SIZE} aria-hidden="true" />
              <Show when={!props.collapsed}><span>{item.label}</span></Show>
              <Show when={count(item.label)}><span class="nav-count" aria-label={`${count(item.label)} active`}>{count(item.label)}</span></Show>
            </button>
          )}</For>
        </>
      )}</For>
      <button type="button" class="sidebar-toggle" title={toggleLabel()} aria-label={toggleLabel()}
        aria-expanded={!props.collapsed} onClick={() => props.toggle()}>
        {props.collapsed ? <ChevronRight size={TOGGLE_ICON_SIZE} /> : <ChevronLeft size={TOGGLE_ICON_SIZE} />}
      </button>
    </nav>
  );
}
