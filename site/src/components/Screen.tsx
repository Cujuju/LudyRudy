import { theme } from '../theme';

const images = import.meta.glob<string>('../../../docs/images/*.png', { eager: true, query: '?url', import: 'default' });

export type ScreenName = 'dashboard' | 'storage' | 'browser' | 'transfers' | 'appearance';
export interface ScreenShot { name: ScreenName; page: string; alt: string }

/** README screenshot of an app page, in the light or dark version the current theme calls for. */
export function Screen(props: { shot: ScreenShot; lazy?: boolean }) {
  return <img src={images[`../../../docs/images/${props.shot.name}-${theme().scheme}.png`]} alt={props.shot.alt}
    width="1280" height="860" loading={props.lazy ? 'lazy' : undefined} />;
}

/** Thumbnail that opens the full screenshot. */
export function ScreenPlate(props: { shot: ScreenShot }) {
  let dialog!: HTMLDialogElement;
  return (
    <>
      <button type="button" class="plate" onClick={() => dialog.showModal()}>
        <Screen shot={{ ...props.shot, alt: '' }} lazy />
        <span>See the {props.shot.page} page</span>
      </button>
      <dialog ref={dialog} class="viewing" aria-label={`${props.shot.page} page`} onClick={() => dialog.close()}>
        <Screen shot={props.shot} lazy />
        <button type="button" class="button">Close</button>
      </dialog>
    </>
  );
}
