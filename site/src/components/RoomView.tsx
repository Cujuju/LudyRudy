import { For, Show } from 'solid-js';
import { Dynamic } from 'solid-js/web';
import type { Room, Study } from '../exhibits/types';
import { ScreenPlate } from './Screen';

export function RoomView(props: { room: Room }) {
  return (
    <section class="room" id={props.room.id} data-hang={props.room.hang} aria-labelledby={`${props.room.id}-title`}>
      <div class="art"><Dynamic component={props.room.Art} /></div>
      <div class="placard">
        <div>
          <h2 id={`${props.room.id}-title`}>{props.room.title}</h2>
          <p class="statement">{props.room.statement}</p>
        </div>
        <div>
          <ul class="features"><For each={props.room.features}>{(feature) => <li>{feature}</li>}</For></ul>
          <Show when={props.room.note}><p class="note">{props.room.note}</p></Show>
        </div>
        <Show when={props.room.screen}>{(shot) => <ScreenPlate shot={shot()} />}</Show>
      </div>
    </section>
  );
}

export function StudyView(props: { study: Study }) {
  return (
    <article class="study" id={props.study.id}>
      <Dynamic component={props.study.Art} />
      <h3>{props.study.title}</h3>
      <p>{props.study.statement}</p>
    </article>
  );
}
