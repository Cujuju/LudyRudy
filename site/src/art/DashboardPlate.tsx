import { Screen } from '../components/Screen';

/** The Dashboard itself, framed. Its drive bay is the work. */
export function DashboardPlate() {
  return (
    <div class="framed">
      <Screen lazy shot={{ name: 'dashboard', page: 'Dashboard', alt: 'Dashboard with three drives linked to Google Drive, Backblaze B2 and S3, plus transfer speed, activity and remotes' }} />
    </div>
  );
}
