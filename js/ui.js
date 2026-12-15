// Small UI toolkit: escaping, forms, sheets (dialogs), toasts, printing.
export const esc = (v) => String(v === null || v === undefined ? '' : v)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const nz = (v, d = '—') => (v === null || v === undefined || v === '' ? d : v);
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function toast(msg, kind = 'info') {
  const el = document.createElement('div');
  el.className = `toast ${kind}`;
  el.textContent = msg;
  document.body.appendChild(el);
  requestAnimationFrame(() => el.classList.add('show'));
  setTimeout(() => { el.classList.remove('show'); setTimeout(() => el.remove(), 300); }, kind === 'error' ? 4500 : 2600);
}

/** Bottom sheet dialog. Returns a Promise resolving to the clicked button value. */
export function sheet({ title = '', html = '', buttons = [['OK', true, 'primary']], onOpen = null }) {
  return new Promise((resolve) => {
    const wrap = document.createElement('div');
    wrap.className = 'sheet-wrap';
    wrap.innerHTML = `<div class="sheet" role="dialog" aria-modal="true">
      ${title ? `<h3>${esc(title)}</h3>` : ''}<div class="sheet-body">${html}</div>
      <div class="sheet-buttons">${buttons.map(([label, , kind], i) =>
        `<button class="btn ${kind || ''}" data-i="${i}">${esc(label)}</button>`).join('')}</div></div>`;
    document.body.appendChild(wrap);
    requestAnimationFrame(() => wrap.classList.add('show'));
    const close = (v) => { wrap.classList.remove('show'); setTimeout(() => wrap.remove(), 200); resolve(v); };
    wrap.addEventListener('click', (e) => {
      const b = e.target.closest('[data-i]');
      if (b) {
        const [, value] = buttons[+b.dataset.i];
        if (typeof value === 'function') { const r = value(wrap); if (r === false) return; close(r); } else close(value);
      } else if (e.target === wrap) close(null);
    });
    if (onOpen) onOpen(wrap);
  });
}
export const confirmSheet = (title, text, okLabel = 'Yes', danger = false) =>
  sheet({ title, html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>`, buttons: [['Cancel', false, ''], [okLabel, true, danger ? 'danger' : 'primary']] });
export const alertSheet = (title, text) => sheet({ title, html: `<p>${esc(text).replace(/\n/g, '<br>')}</p>` });

// ------------------------------------------------------------------ forms
export function fieldHtml([name, label, type, opts], value) {
  const v = value === null || value === undefined ? '' : value;
  const id = `f_${name}`;
  let input;
  if (type === 'area') input = `<textarea id="${id}" name="${name}" rows="3">${esc(v)}</textarea>`;
  else if (type === 'rtl') input = `<textarea id="${id}" name="${name}" rows="3" dir="rtl">${esc(v)}</textarea>`;
  else if (type === 'select') {
    const list = opts.includes(v) || v === '' ? opts : [v, ...opts];
    input = `<select id="${id}" name="${name}">${list.map((o) => `<option value="${esc(o)}"${o === v ? ' selected' : ''}>${esc(o || '—')}</option>`).join('')}</select>`;
  } else if (type === 'date') input = `<input id="${id}" name="${name}" type="date" value="${esc(String(v).slice(0, 10))}">`;
  else if (type === 'int') input = `<input id="${id}" name="${name}" type="number" inputmode="numeric" step="1" value="${esc(v)}">`;
  else if (type === 'num') input = `<input id="${id}" name="${name}" type="number" inputmode="decimal" step="0.1" value="${esc(v)}">`;
  else input = `<input id="${id}" name="${name}" type="text" value="${esc(v)}" autocomplete="off">`;
  return `<label class="field" for="${id}"><span>${esc(label)}</span>${input}</label>`;
}

export function formHtml(fields, data = {}) { return fields.map((f) => fieldHtml(f, data[f[0]])).join(''); }

export function collect(root, fields) {
  const out = {};
  for (const [name, , type] of fields) {
    const el = root.querySelector(`[name="${name}"]`);
    if (!el) continue;
    let v = el.value;
    if (typeof v === 'string') v = v.trim();
    if (v === '') v = null;
    else if (type === 'int') v = Number.isFinite(+v) ? Math.round(+v) : null;
    else if (type === 'num') v = Number.isFinite(+v) ? +v : null;
    out[name] = v;
  }
  return out;
}

export function chip(text, level = 'info') { return `<span class="chip ${level}">${esc(text)}</span>`; }

// ------------------------------------------------------------------ printing
export function printDoc(title, patientLine, bodyHtml) {
  const el = document.getElementById('print');
  const today = new Date().toISOString().slice(0, 10);
  el.innerHTML = `<div class="ph"><img src="assets/clinic-logo.jpg" alt=""><div><b>Dr. Mustafa Mohammed Abbas Clinic</b><br>
    <small>Obstetrics, Gynaecology &amp; Fertility Clinic</small></div><small class="pd">${today}</small></div>
    <h2>${esc(title)}</h2><p>${patientLine}</p>${bodyHtml}<p class="sig">Signature: ______________________</p>`;
  setTimeout(() => window.print(), 150);
}
export function kvTable(pairs) {
  return `<table class="kv">${pairs.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(nz(v)).replace(/\n/g, '<br>')}</td></tr>`).join('')}</table>`;
}
