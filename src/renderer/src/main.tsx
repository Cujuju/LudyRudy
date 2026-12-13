import { render } from 'solid-js/web';
import { SYSTEM_THEME } from '@shared/themes';
import { setHourCycle } from '@shared/timeFormat';
import { Root } from './Root';
import { applyTheme } from './lib/format';
import './styles/tokens.css';
import './styles/base.css';
import './styles/components.css';
import './styles/forms.css';
import './styles/pages.css';
import './styles/workspace.css';
import './styles/browser.css';
import './styles/page-panels.css';
import './styles/theme-picker.css';
import './styles/logs.css';

if (window.api) setHourCycle(window.api.hourCycle);
applyTheme(SYSTEM_THEME, matchMedia('(prefers-color-scheme: dark)').matches);
render(() => <Root />, document.getElementById('root')!);
