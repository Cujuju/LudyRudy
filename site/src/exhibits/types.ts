import type { Component } from 'solid-js';
import type { ScreenShot } from '../components/Screen';

interface Label {
  /** Anchor in the page URL. */
  id: string;
  title: string;
  statement: string;
  Art: Component;
}

/** A large work with its own wall. */
export interface Room extends Label {
  /** `full` spans the page; `left` and `right` say which side the art hangs on. */
  hang: 'full' | 'left' | 'right';
  features: string[];
  /** Requirement or limit, shown under the features. */
  note?: string;
  screen?: ScreenShot;
}

/** A small work, hung with the others in the cabinet. */
export type Study = Label;
