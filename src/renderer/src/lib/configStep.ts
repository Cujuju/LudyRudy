import type { PendingRemoteConfig } from '@shared/types';

/** What the user knows when rclone pauses: whether they're editing, and whether they changed the OAuth client. */
export interface ConfigStepContext { editing: boolean; clientChanged: boolean }
export type StepAction = { label: string; kind: 'answer' | 'edit' };
interface StepCopy { title: string; body: string; primary: StepAction; secondary?: StepAction }

export function configStepCopy(question: PendingRemoteConfig['question'], context: ConfigStepContext): StepCopy {
  const editAction = (label: string): StepAction | undefined => context.editing ? { label, kind: 'edit' } : undefined;
  switch (question) {
    case 'shared-client':
      return {
        title: 'Use rclone’s shared client?',
        body: 'No client ID is set, so rclone will connect with the client it shares with all rclone users. It works, but it is often rate-limited. Your own client ID and secret avoid that.',
        primary: { label: 'Use shared client', kind: 'answer' },
        secondary: editAction('Enter my own client'),
      };
    case 'refresh-token':
      if (context.clientChanged) {
        return {
          title: 'Sign in again to use the new client',
          body: 'Your new client ID and secret are saved. Your account sign-in still belongs to the old client and will stop working, so sign in again, then save.',
          primary: { label: 'Sign in again', kind: 'edit' },
        };
      }
      return context.editing ? {
        title: 'Keep your account sign-in?',
        body: 'Your changes are saved. This remote is still signed in to your account, and keeping that sign-in is usually right.',
        primary: { label: 'Keep sign-in', kind: 'answer' },
        secondary: { label: 'Sign in again', kind: 'edit' },
      } : {
        title: 'Finish connecting your account',
        body: 'Your account sign-in is ready. Finish to save it with this remote.',
        primary: { label: 'Finish', kind: 'answer' },
      };
    case 'shared-drive':
      return {
        title: 'Shared drives are set separately',
        body: 'LudyRudy can’t pick a Google shared drive during setup. To use one, set its ID in Advanced options under team_drive.',
        primary: { label: 'Continue without shared drive', kind: 'answer' },
      };
  }
}
