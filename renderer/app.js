import { initSocialApp } from './social/app.js';

document.addEventListener('DOMContentLoaded', () => {
  initSocialApp().catch((error) => {
    console.error('[social-app] failed to boot', error);
    const app = document.getElementById('app');
    if (!app) return;
    // F-01: build the error display via DOM APIs so error.stack is never
    // interpolated unescaped into innerHTML (stacks carry file paths/usernames
    // that could reach the preload bridge if the string contained markup).
    // A6 (Phase 5, LANE A): tokenized to the Signal theme vars (00-base.css
    // :root, which loads via <link> independent of initSocialApp/theme.js
    // having run) so a boot failure still renders on-brand in both light and
    // dark mode instead of a hardcoded-light flash. Literal fallbacks kept
    // in the var(--x, LITERAL) form for the (unexpected) case the stylesheet
    // itself failed to load.
    const wrap = document.createElement('div');
    wrap.setAttribute('style', 'padding:var(--space-8, 32px);font-family:var(--font-sans, ui-sans-serif, system-ui, sans-serif);background:var(--surface, #fff);border:1px solid var(--border, #ddd);border-radius:var(--radius-lg, 10px);');
    const h1 = document.createElement('h1');
    h1.setAttribute('style', 'margin:0 0 12px;');
    h1.textContent = 'Fanmetrics failed to boot';
    const p = document.createElement('p');
    p.setAttribute('style', 'margin:0 0 8px;color:var(--text-3, #666);');
    p.textContent = 'Check the renderer console for details.';
    const pre = document.createElement('pre');
    pre.setAttribute('style', 'white-space:pre-wrap;background:var(--surface-2, #f5f5f5);border-radius:var(--radius-lg, 10px);padding:16px;');
    pre.textContent = String(error && error.stack || error);
    wrap.appendChild(h1);
    wrap.appendChild(p);
    wrap.appendChild(pre);
    app.appendChild(wrap);
  });
});
