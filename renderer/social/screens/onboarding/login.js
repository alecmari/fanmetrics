// screens/onboarding/login.js — the static portal-login screen (unit 9,
// bucket O; U9-R13).
//
// STATIC AND INERT BY CONSTRUCTION. This screen has no backend of any kind
// this run: no auth IPC channel, no credential store, no session, no
// `window.api.*` call, no fetch. It renders the fields an operator will
// eventually type into, labels them honestly, states the portal doctrine as
// fact, and disables the submit.
//
// Three deliberate structural choices, each load-bearing for the inert
// contract:
//
//  1. NO `<form>` ELEMENT. A `<form>` supports implicit submission (Enter in a
//     text field), which in a file:// Electron renderer would navigate away
//     from the app shell. A labelled `role="group"` container carries the same
//     semantics for a screen that cannot submit anything, and removes the one
//     path by which an inert screen could stop being inert. `autocomplete` and
//     `<label for>` work identically outside a form.
//  2. THE SUBMIT BUTTON REGISTERS NO ACTION. It is `disabled` +
//     `aria-disabled="true"` and carries NO `data-action`, so it is never a
//     dead live target — the same posture U9-R3 fixed for the Journal's
//     pop-out affordance.
//  3. NO CREDENTIAL VALUE IS READ, STORED, DEFAULTED OR ECHOED. The fields
//     render with no `value` attribute, nothing in this bucket reads them back,
//     and the VM never carries one (see adapter.js's buildLogin).
//
// TODO(portal-auth): wire this to the portal account store when it exists —
// an org admin creates the account in the web portal, the portal emails a link
// that sets the password, and this app authenticates against that store. That
// is main-process + IPC work (a new channel, a session store, and a preload
// surface), all of which is out of scope for this UI-only run
// (UNIT-9-BUILD-BRIEF.md §9 anti-goals: "any real auth, permission or sync
// backend; any window.api.* addition; any new IPC channel").
//
// Pure HTML-string render. Every interpolated string passes through
// escapeHtml(); no inline on* handlers anywhere.
import { escapeHtml } from '../../lib.js';
import { loadingRows, offlineNote } from '../../components/section-grammar.js';

function _field(f) {
  const inputmode = f.inputmode ? ` inputmode="${escapeHtml(f.inputmode)}"` : '';
  const placeholder = f.placeholder ? ` placeholder="${escapeHtml(f.placeholder)}"` : '';
  return `
        <div class="onb-field">
          <label class="onb-label" for="${escapeHtml(f.id)}">${escapeHtml(f.label)}</label>
          <input class="onb-input" id="${escapeHtml(f.id)}" name="${escapeHtml(f.id)}"
                 type="${escapeHtml(f.type)}" autocomplete="${escapeHtml(f.autocomplete)}"${inputmode}${placeholder} />
        </div>`;
}

export function renderLogin(vm, _ctx = {}) {
  if (!vm || !vm.login) return '';
  const L = vm.login;

  // initial loading — the same static-geometry skeleton the flow uses. Reached
  // only when the shell is still booting; nothing on this screen fetches.
  if (vm.state === 'loading') {
    return `
    <div class="page onb-page" data-onb="login">
      <section class="onb-measure onb-measure--login">
        ${loadingRows({ rows: 3 })}
      </section>
    </div>`;
  }

  const offline = vm.offline ? offlineNote(L.offlineNote) : '';
  const fields = L.fields.map(_field).join('');

  return `
    <div class="page onb-page" data-onb="login">
      <section class="onb-measure onb-measure--login" aria-labelledby="onb-anchor">
        <p class="onb-brand">${escapeHtml(L.product)}</p>
        <h1 class="onb-anchor" id="onb-anchor">${escapeHtml(L.title)}</h1>
        <p class="onb-lede">${escapeHtml(L.doctrine)}</p>
        ${offline}
        <div class="onb-form" role="group" aria-labelledby="onb-anchor">
          ${fields}
          <button type="button" class="btn primary onb-submit" disabled aria-disabled="true">${escapeHtml(L.submitLabel)}</button>
          <p class="onb-inert-note">${escapeHtml(L.inertNote)}</p>
        </div>
        <p class="onb-note">${escapeHtml(L.recoveryNote)}</p>
      </section>
    </div>`;
}
