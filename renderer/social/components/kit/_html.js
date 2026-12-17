// components/kit/_html.js — the kit's one escape helper (1.9 Plan B, Task 6).
//
// Kit modules may import only from components/kit/ and lib/passport-format.js
// (the capture window loads them too), so lib.js's escapeHtml() is out of
// reach. This is the same rule, byte for byte: bidi control characters are
// dropped, then & < > " ' are escaped. Every kit module that writes a value
// into an HTML string imports it from here. Not a KIT entry; index.js does not
// re-export it.

export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
