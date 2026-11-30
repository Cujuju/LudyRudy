import { APP_NAME } from '@shared/app';
import { OAUTH_TEMPLATE_STYLES } from './oauthTemplateStyles';

const HTML_ESCAPE: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;',
};

function sanitizeLabel(value: string): string {
  return value.replaceAll('{{', '').replaceAll('}}', '').replace(/[&<>"']/g, (ch) => HTML_ESCAPE[ch]!);
}

/** Builds a self-contained Go html/template for `rclone authorize --template`. */
export function renderOAuthTemplate(providerLabel: string): string {
  const provider = sanitizeLabel(providerLabel.trim() || 'Account');
  const app = sanitizeLabel(APP_NAME);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <meta name="color-scheme" content="dark light" />
  <title>{{ if .OK }}Authorized{{ else }}Authorization failed{{ end }} — ${app}</title>
${OAUTH_TEMPLATE_STYLES}
</head>
<body data-state="{{ if .OK }}ok{{ else }}error{{ end }}">
  <main class="sheet">
    <header class="brand">
      <svg class="brand-mark" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <rect width="32" height="32" rx="7.5" fill="#12364d" />
        <path d="M16 6.2L24.2 9.4V16.2C24.2 21.1 20.7 25.1 16 26.8C11.3 25.1 7.8 21.1 7.8 16.2V9.4L16 6.2Z"
              stroke="#6be8cc" stroke-width="2" stroke-linejoin="round" />
        <path d="M12.2 19.6H20.1C21.3 19.6 22.2 18.7 22.2 17.6C22.2 16.5 21.4 15.7 20.3 15.6C19.9 13.7 18.2 12.4 16.2 12.4C14.4 12.4 12.9 13.5 12.3 15.1C11 15.3 10 16.4 10 17.7C10 18.8 11 19.6 12.2 19.6Z"
              fill="#edf6f9" />
      </svg>
      <span>${app}</span>
    </header>

    <section class="conduit-stage" aria-label="Authorization handoff">
      <div class="conduit">
        <div class="node">
          <span class="node-name">${provider}</span>
          <span class="node-sub">{{ if .OK }}Verified{{ else }}Not authorized{{ end }}</span>
        </div>

        <div class="rail rail-left" aria-hidden="true"></div>

        <div class="shield-hub" aria-hidden="true">
          <svg viewBox="0 0 36 36" fill="none">
            <path d="M18 3.5L30.5 8.2V17.6C30.5 24.8 25.2 30.6 18 33C10.8 30.6 5.5 24.8 5.5 17.6V8.2L18 3.5Z"
                  stroke="var(--signal)" stroke-width="2.2" stroke-linejoin="round" />
            {{ if .OK }}
            <path d="M12.6 18.2L16.3 21.9L23.8 14.4"
                  stroke="var(--signal)" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" />
            {{ else }}
            <path d="M13.5 13.5L22.5 22.5M22.5 13.5L13.5 22.5"
                  stroke="var(--signal)" stroke-width="2.4" stroke-linecap="round" />
            {{ end }}
          </svg>
        </div>

        <div class="rail rail-right" aria-hidden="true"></div>

        <div class="node">
          <span class="node-name">${app}</span>
          <span class="node-sub mono" id="node-host">127.0.0.1</span>
        </div>
      </div>
    </section>

    <section class="copy">
      <div class="copy-text">
        {{ if .OK }}
        <h1>${provider} connected.</h1>
        <p class="lead">Return to ${app} to finish setup.</p>
        {{ else }}
        <h1>${provider} authorization failed.</h1>
        <p class="lead">
          {{ if .Description }}{{ .Description }}{{ else if .Name }}{{ .Name }}{{ else }}Return to ${app} and try again.{{ end }}
          {{ if .HelpURL }}<a href="{{ .HelpURL }}">Help</a>{{ end }}
        </p>
        {{ end }}
      </div>

      <div class="actions">
        <button class="btn-close" type="button" id="close-tab">Close tab</button>
        <span class="hint" id="close-hint" aria-live="polite"></span>
      </div>
    </section>

    <footer class="receipt">
      <span class="receipt-status">
        <span class="dot" aria-hidden="true"></span>
        Local loopback
      </span>
      <span class="receipt-endpoint" id="receipt-endpoint">127.0.0.1:53682</span>
    </footer>
  </main>

  <script>
    const host = window.location.host;
    if (host) {
      document.getElementById('receipt-endpoint').textContent = host;
      document.getElementById('node-host').textContent = window.location.hostname || '127.0.0.1';
    }
    const button = document.getElementById('close-tab');
    const hint = document.getElementById('close-hint');
    const isMac = /Mac|iPhone|iPad/i.test(navigator.platform || navigator.userAgent);
    button.addEventListener('click', () => {
      window.close();
      setTimeout(() => {
        hint.innerHTML = isMac
          ? 'Press <kbd>⌘W</kbd> to close.'
          : 'Press <kbd>Ctrl+W</kbd> to close.';
      }, 150);
    });
  </script>
</body>
</html>
`;
}
