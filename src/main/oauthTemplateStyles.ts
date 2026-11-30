export const OAUTH_TEMPLATE_STYLES = `  <style>
    :root {
      --bg: #08131d;
      --bg-glow: rgba(107, 232, 204, 0.085);
      --surface: #0d1d2b;
      --surface-node: #112638;
      --border: #1b364b;
      --border-strong: #2b526e;
      --ink: #edf6f9;
      --ink-secondary: #92aec2;
      --ink-muted: #64849a;
      --signal: #6be8cc;
      --signal-dim: rgba(107, 232, 204, 0.13);
      --signal-border: rgba(107, 232, 204, 0.45);
      --signal-rail: rgba(107, 232, 204, 0.55);
      --font-sans: 'Segoe UI Variable Display', 'Segoe UI', -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
      --font-mono: 'SF Mono', Consolas, 'Liberation Mono', ui-monospace, monospace;
      --radius-node: 8px;
      --radius-btn: 7px;
    }

    body[data-state='error'] {
      --bg-glow: rgba(239, 68, 68, 0.09);
      --signal: #f87171;
      --signal-dim: rgba(239, 68, 68, 0.14);
      --signal-border: rgba(239, 68, 68, 0.45);
      --signal-rail: rgba(239, 68, 68, 0.45);
    }

    @media (prefers-color-scheme: light) {
      :root {
        --bg: #f1f5f8;
        --bg-glow: rgba(13, 138, 114, 0.07);
        --surface: #ffffff;
        --surface-node: #f7fafc;
        --border: #d2dfe8;
        --border-strong: #adc3d2;
        --ink: #0d2233;
        --ink-secondary: #415c70;
        --ink-muted: #658094;
        --signal: #0d8a72;
        --signal-dim: rgba(13, 138, 114, 0.1);
        --signal-border: rgba(13, 138, 114, 0.38);
        --signal-rail: rgba(13, 138, 114, 0.45);
      }

      body[data-state='error'] {
        --bg-glow: rgba(220, 38, 38, 0.07);
        --signal: #dc2626;
        --signal-dim: rgba(220, 38, 38, 0.1);
        --signal-border: rgba(220, 38, 38, 0.38);
        --signal-rail: rgba(220, 38, 38, 0.42);
      }
    }

    *, *::before, *::after { box-sizing: border-box; }
    html, body { height: 100%; margin: 0; }

    body {
      font-family: var(--font-sans);
      font-size: 15px;
      line-height: 1.55;
      color: var(--ink);
      background: radial-gradient(640px 340px at 50% 24%, var(--bg-glow), transparent 72%), var(--bg);
      display: grid;
      place-items: center;
      padding: clamp(20px, 5vw, 48px);
      -webkit-font-smoothing: antialiased;
    }

    .sheet { width: 100%; max-width: 560px; display: grid; gap: 30px; }

    .brand {
      display: inline-flex;
      align-items: center;
      gap: 10px;
      color: var(--ink-secondary);
      font-size: 14px;
      font-weight: 600;
      letter-spacing: -0.01em;
    }

    .brand-mark { width: 22px; height: 22px; display: block; }

    .conduit-stage {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 24px 22px;
    }

    .conduit {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 54px auto 54px minmax(0, 1fr);
      align-items: center;
    }

    .node {
      display: grid;
      gap: 2px;
      min-width: 0;
      padding: 12px 14px;
      background: var(--surface-node);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-node);
    }

    .node-name {
      font-size: 14px;
      font-weight: 620;
      color: var(--ink);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .node-sub {
      font-size: 12px;
      color: var(--ink-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .node-sub.mono {
      font-family: var(--font-mono);
      font-variant-numeric: tabular-nums;
      font-size: 11.5px;
    }

    .rail { position: relative; height: 1.5px; background: var(--signal-rail); }

    .rail::after {
      content: '';
      position: absolute;
      left: 50%;
      top: 50%;
      width: 5px;
      height: 5px;
      border-radius: 50%;
      transform: translate(-50%, -50%);
      background: var(--signal);
    }

    .rail::before {
      content: '';
      position: absolute;
      inset: -1px 0;
      background: linear-gradient(90deg, transparent, var(--signal), transparent);
      opacity: 0;
      animation: signal-sweep 900ms cubic-bezier(0.22, 1, 0.36, 1) 120ms 1;
    }

    .rail-right::before { animation-delay: 320ms; }

    .shield-hub {
      width: 58px;
      height: 58px;
      display: grid;
      place-items: center;
      border-radius: 14px;
      background: var(--signal-dim);
      border: 1px solid var(--signal-border);
      box-shadow: 0 0 24px -6px var(--signal-dim);
    }

    .shield-hub svg { width: 34px; height: 34px; display: block; }

    .copy { display: flex; justify-content: space-between; align-items: flex-start; gap: 20px; }
    .copy-text { display: grid; gap: 6px; min-width: 0; }

    h1 {
      margin: 0;
      font-size: clamp(23px, 4vw, 28px);
      line-height: 1.2;
      font-weight: 660;
      letter-spacing: -0.025em;
      color: var(--ink);
    }

    .lead { margin: 0; color: var(--ink-secondary); font-size: 15px; line-height: 1.5; }
    .lead a { color: var(--signal); }

    .actions { display: grid; justify-items: end; gap: 8px; flex-shrink: 0; padding-top: 2px; }

    .btn-close {
      appearance: none;
      font: inherit;
      font-size: 14px;
      font-weight: 600;
      color: var(--ink);
      background: var(--surface);
      border: 1px solid var(--border-strong);
      border-radius: var(--radius-btn);
      padding: 9px 16px;
      white-space: nowrap;
      cursor: pointer;
      transition: border-color 140ms ease, background-color 140ms ease;
    }

    .btn-close:hover { border-color: var(--signal-border); background: var(--signal-dim); }
    .btn-close:focus-visible { outline: 2px solid var(--signal); outline-offset: 2px; }

    .hint { font-size: 12.5px; color: var(--ink-muted); text-align: right; }
    .hint:empty { display: none; }

    .hint kbd {
      font-family: var(--font-mono);
      font-size: 12px;
      padding: 2px 6px;
      border-radius: 4px;
      border: 1px solid var(--border-strong);
      background: var(--surface);
      color: var(--ink-secondary);
    }

    .receipt {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      padding-top: 18px;
      border-top: 1px solid var(--border);
      font-size: 12.5px;
      color: var(--ink-muted);
    }

    .receipt-status { display: inline-flex; align-items: center; gap: 8px; }
    .receipt-endpoint { font-family: var(--font-mono); font-variant-numeric: tabular-nums; font-size: 12px; }
    .dot { width: 7px; height: 7px; border-radius: 50%; background: var(--signal); flex-shrink: 0; }

    @keyframes signal-sweep {
      0% { transform: translateX(-60%); opacity: 0; }
      40% { opacity: 1; }
      100% { transform: translateX(60%); opacity: 0; }
    }

    @media (prefers-reduced-motion: reduce) {
      .rail::before { animation: none; display: none; }
    }

    @media (max-width: 520px) {
      .conduit { grid-template-columns: 1fr; justify-items: stretch; }
      .rail { width: 1.5px; height: 22px; justify-self: center; }
      .rail::before { display: none; }
      .shield-hub { justify-self: center; }
      .copy { flex-direction: column; align-items: flex-start; }
      .actions { justify-items: start; }
      .hint { text-align: left; }
      .receipt { flex-direction: column; align-items: flex-start; }
    }
  </style>`;
