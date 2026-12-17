// Dr. Mustafa Mohammed Abbas Clinic — mobile app (offline-first, end-to-end encrypted sync).
import * as C from './clinical.js';
import * as RX from './rx.js';
import { TABLES, PREG_STATUS } from './schema.js';
import * as DB from './store.js';
import { syncNow, syncSoon, startAutoSync, stopAutoSync, status as syncStatus } from './sync.js';
import { wrapKey, unwrapKey, randomHex } from './crypto.js';
import { esc, nz, $, $$, toast, sheet, confirmSheet, alertSheet, formHtml, collect, chip, printDoc, kvTable } from './ui.js';

export const APP_VERSION = '3.0.1';
const view = $('#view');
const titleEl = $('#title');
const IDLE_LOCK_MS = 5 * 60 * 1000;
let lastActivity = Date.now();

// =========================================================== data helpers
const byDesc = (f) => (a, b) => String(b[f] || '').localeCompare(String(a[f] || ''));
const patient = (u) => DB.get('patients', u);
const obOf = (pu) => DB.get('ob_history', 'ob-' + pu);
const pregsOf = (pu) => DB.where('pregnancies', 'patient_id', pu)
  .sort((a, b) => (Number(b.pregnancy_number) || 0) - (Number(a.pregnancy_number) || 0) || String(b.created_at).localeCompare(String(a.created_at)));
const ongoingPreg = (pu) => pregsOf(pu).find((p) => p.status === 'Ongoing') || null;
const visitsOf = (gu) => DB.where('visits', 'pregnancy_id', gu).sort((a, b) =>
  String(b.visit_date || '').localeCompare(String(a.visit_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
const deliveryOf = (gu) => DB.get('deliveries', 'del-' + gu);
const idLabel = (p) => (p && p.clinic_id ? `ID ${p.clinic_id}` : 'new');
const today = () => C.todayIso();
function pregGa(p, on) { const ga = C.gaDaysOn(C.pregStart(p), on); return ga !== null && ga >= 0 && ga <= C.MAX_GA_DAYS ? ga : null; }
function lastBp(gu) {
  const v = visitsOf(gu)[0];
  if (!v) return [null, null];
  return v.bp_systolic ? [Number(v.bp_systolic), Number(v.bp_diastolic)] : C.parseBp(v.bp);
}

function rxContext(pu) {
  const p = patient(pu) || {};
  const ob = obOf(pu) || {};
  const g = ongoingPreg(pu);
  const ctx = RX.newContext();
  ctx.age = C.ageYears(p.dob);
  ctx.allergies = p.allergies || '';
  ctx.history_text = [p.medical_history, p.surgical_history, ob.gyn_history, g && g.notes].map((x) => x || '').join(' ');
  ctx.family_text = p.family_history || '';
  ctx.para = ob.para === null || ob.para === undefined || ob.para === '' ? null : Number(ob.para);
  ctx.rh_negative = C.isRhNegative(p.blood_group, g && g.rh_status);
  if (g) {
    const ga = pregGa(g);
    if (ga !== null) { ctx.ongoing_pregnancy = true; ctx.pregnancy_start = C.pregStart(g); ctx.ga_days = ga; }
    [ctx.last_sbp, ctx.last_dbp] = lastBp(g.uuid);
  }
  const dels = pregsOf(pu).map((x) => deliveryOf(x.uuid)).filter(Boolean).map((d) => d.delivery_datetime).filter(Boolean).sort();
  if (dels.length) ctx.days_since_delivery = C.todayNum() - C.dayNum(dels[dels.length - 1]);
  return ctx;
}

// =========================================================== shell / routing
function setTitle(t, back = false) {
  titleEl.textContent = t;
  $('#back').hidden = !back;
}
function go(hash) { if (location.hash === hash) render(); else location.hash = hash; }
function parseHash() {
  const h = location.hash || '#/home';
  const [path, qs] = h.slice(1).split('?');
  return { parts: path.split('/').filter(Boolean), q: new URLSearchParams(qs || '') };
}

const ROUTES = {
  home: () => home(), patients: () => patientsScreen(), p: (a) => patientPage(a[0], a[1] || 'summary'),
  'patient-edit': (a, q) => patientForm(a[0]), 'preg-edit': (a, q) => pregnancyForm(a[0], q.get('patient')),
  preg: (a) => pregnancyPage(a[0]), visit: (a) => visitView(a[0]), delivery: (a) => deliveryForm(a[0]),
  gv: (a) => gynVisitView(a[0]), case: (a) => casePage(a[0]), ov: (a) => ovulationPage(a[0]), ivf: (a) => ivfPage(a[0]),
  edit: (a, q) => editForm(a[0], a[1], q.get('parent')), rx: (a, q) => rxWriter(a[0], q), rxv: (a) => rxView(a[0]),
  more: () => moreScreen(), robson: () => robsonScreen(), templates: () => templatesScreen(), sync: () => syncScreen(),
};

function render() {
  if (!DB.S.key) return;
  const { parts, q } = parseHash();
  const fn = ROUTES[parts[0]] || ROUTES.home;
  $$('.tabbar a').forEach((a) => a.classList.toggle('on', a.dataset.tab === ({ p: 'patients', preg: 'patients', visit: 'patients',
    gv: 'patients', case: 'patients', ov: 'patients', ivf: 'patients', rx: 'patients', rxv: 'patients', 'patient-edit': 'patients',
    'preg-edit': 'patients', delivery: 'patients', edit: 'patients', robson: 'more', templates: 'more', sync: 'more' }[parts[0]] || parts[0] || 'home')));
  try { fn(parts.slice(1), q); } catch (e) { console.error(e); view.innerHTML = `<div class="card error">Something went wrong: ${esc(e.message)}</div>`; }
  window.scrollTo(0, 0);
}
window.addEventListener('hashchange', render);

// =========================================================== banner
function bannerHtml(pu) {
  const p = patient(pu);
  if (!p) return '';
  const ob = obOf(pu);
  const g = ongoingPreg(pu);
  const age = C.ageYears(p.dob);
  const parts = [age !== null ? `Age ${age}` : 'Age —', `Blood ${p.blood_group || '—'}`];
  if (ob) parts.push(`G${ob.gravida || 0} P${ob.para || 0}+${ob.abortions || 0}`);
  let ga = null;
  if (g) { ga = pregGa(g); parts.push(`Preg #${nz(g.pregnancy_number, '?')}: GA ${C.gaText(ga) || '—'} · EDD ${g.edd || '—'}`); }
  const chips = [];
  const al = String(p.allergies || '').trim();
  if (al && !RX.NO_ALLERGY_WORDS.has(al.toLowerCase())) chips.push(['danger', `⚠ Allergy: ${al.slice(0, 40)}`]);
  const rhNeg = C.isRhNegative(p.blood_group, g && g.rh_status);
  if (g) {
    const [s, d] = lastBp(g.uuid);
    chips.push(...C.antenatalReminders(ga, rhNeg, Number(ob && ob.previous_cs) || 0, age, s, d));
  } else {
    if (rhNeg) chips.push(['warn', 'Rh negative']);
    if (ob && Number(ob.previous_cs)) chips.push(['info', `Previous CS ×${ob.previous_cs}`]);
  }
  return `<div class="banner"><div class="bn-top"><div><div class="bn-name">${esc(p.full_name)}</div>
    <div class="bn-sub">${esc(idLabel(p))}${p.phone ? ` · <a href="tel:${esc(p.phone)}">📞 ${esc(p.phone)}</a>` : ''}</div></div></div>
    <div class="bn-details">${parts.map(esc).join(' · ')}</div>
    ${chips.length ? `<div class="chips">${chips.slice(0, 6).map(([l, t]) => chip(t, l)).join('')}</div>` : ''}</div>`;
}

// =========================================================== home
function followUps() {
  const t = C.todayNum();
  const rows = [];
  for (const g of DB.all('pregnancies').filter((x) => x.status === 'Ongoing')) {
    const v = visitsOf(g.uuid)[0];
    if (v && v.next_visit) rows.push([g.patient_id, v.next_visit, 'Antenatal']);
  }
  const byPatient = {};
  for (const v of DB.all('gynaecology_visits')) {
    const cur = byPatient[v.patient_id];
    if (!cur || String(v.visit_date) > String(cur.visit_date)) byPatient[v.patient_id] = v;
  }
  for (const v of Object.values(byPatient)) if (v.next_follow_up) rows.push([v.patient_id, v.next_follow_up, 'Gynaecology']);
  return rows.map(([pu, d, kind]) => {
    const delta = C.dayNum(d) - t;
    let st = null;
    if (delta >= -60 && delta < 0) st = `Overdue ${-delta}d`; else if (delta === 0) st = 'Today'; else if (delta > 0 && delta <= 7) st = `In ${delta}d`;
    return st && patient(pu) ? { pu, d, kind, st, overdue: delta < 0 } : null;
  }).filter(Boolean).sort((a, b) => a.d.localeCompare(b.d));
}

function home() {
  setTitle('Clinic');
  const fu = followUps();
  const edd = DB.all('pregnancies').filter((g) => g.status === 'Ongoing' && g.edd && C.dayNum(g.edd) - C.todayNum() <= 28 && patient(g.patient_id))
    .sort((a, b) => a.edd.localeCompare(b.edd));
  const monthStart = today().slice(0, 8) + '01';
  const nMonth = DB.all('visits').filter((v) => String(v.visit_date) >= monthStart).length +
    DB.all('gynaecology_visits').filter((v) => String(v.visit_date) >= monthStart).length;
  view.innerHTML = `
    <div class="search-row"><input id="q" type="search" placeholder="🔍 Find patient — name, phone or ID" autocomplete="off"></div>
    <div id="qres"></div>
    <div class="stats">
      <div class="stat"><b>${DB.all('patients').length}</b><span>Patients</span></div>
      <div class="stat"><b>${DB.all('pregnancies').filter((g) => g.status === 'Ongoing').length}</b><span>Ongoing pregnancies</span></div>
      <div class="stat"><b>${nMonth}</b><span>Visits this month</span></div>
      <div class="stat"><b>${fu.filter((x) => !x.overdue).length}</b><span>Due in 7 days</span></div>
    </div>
    <h2 class="sec">Follow-ups</h2>
    ${fu.length ? `<div class="list">${fu.map((x) => `<a class="row" href="#/p/${x.pu}/summary">
       <div><b>${esc(patient(x.pu).full_name)}</b><small>${esc(x.kind)} · ${esc(x.d)}</small></div>
       <span class="pill ${x.overdue ? 'danger' : x.st === 'Today' ? 'ok' : ''}">${esc(x.st)}</span></a>`).join('')}</div>`
      : '<p class="muted">No follow-ups overdue or due in the next 7 days.</p>'}
    <h2 class="sec">Expected deliveries (next 4 weeks / past EDD)</h2>
    ${edd.length ? `<div class="list">${edd.map((g) => `<a class="row" href="#/preg/${g.uuid}"><div><b>${esc(patient(g.patient_id).full_name)}</b>
       <small>EDD ${esc(g.edd)} · GA ${esc(C.gaText(pregGa(g)) || '—')}</small></div><span class="chev">›</span></a>`).join('')}</div>`
      : '<p class="muted">None.</p>'}
    <a class="btn primary block" href="#/patient-edit/new">＋ New patient</a>`;
  bindSearch($('#q'), $('#qres'), 6);
}

function searchPatients(q) {
  q = q.trim().toLowerCase();
  if (!q) return [];
  return DB.all('patients').filter((p) => String(p.full_name || '').toLowerCase().includes(q) ||
    String(p.phone || '').replace(/\s/g, '').includes(q.replace(/\s/g, '')) || String(p.clinic_id || '') === q)
    .sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)));
}
function patientRow(p) {
  const age = C.ageYears(p.dob);
  return `<a class="row" href="#/p/${p.uuid}/summary"><div><b>${esc(p.full_name)}</b>
    <small>${esc(idLabel(p))}${age !== null ? ` · ${age} y` : ''}${p.phone ? ` · ${esc(p.phone)}` : ''}</small></div><span class="chev">›</span></a>`;
}
function bindSearch(input, out, limit) {
  const run = () => {
    const r = searchPatients(input.value);
    out.innerHTML = input.value.trim() ? (r.length ? `<div class="list">${r.slice(0, limit).map(patientRow).join('')}</div>` : '<p class="muted">No matching patient.</p>') : '';
  };
  input.addEventListener('input', run);
}

// =========================================================== patients
function patientsScreen() {
  setTitle('Patients');
  const list = DB.all('patients').sort(byDesc('created_at'));
  view.innerHTML = `<div class="search-row"><input id="q" type="search" placeholder="🔍 Name, phone or ID" autocomplete="off"></div>
    <a class="btn primary block" href="#/patient-edit/new">＋ New patient</a>
    <div id="res" class="list">${list.slice(0, 200).map(patientRow).join('')}</div>
    ${list.length > 200 ? '<p class="muted">Showing the 200 most recent — search to find others.</p>' : ''}`;
  const q = $('#q');
  q.addEventListener('input', () => {
    const r = q.value.trim() ? searchPatients(q.value) : list.slice(0, 200);
    $('#res').innerHTML = r.map(patientRow).join('') || '<p class="muted">No matching patient.</p>';
  });
}

const OB_FIELDS = TABLES.ob_history.fields;

function patientForm(u) {
  const isNew = u === 'new';
  const p = isNew ? {} : patient(u);
  if (!p) return go('#/patients');
  const ob = isNew ? {} : (obOf(u) || {});
  setTitle(isNew ? 'New patient' : 'Edit patient', true);
  view.innerHTML = `<form id="f" class="card form">${formHtml(TABLES.patients.fields, p)}
    <h3 class="sub">Obstetric & gynaecological history</h3><div class="grid3">${formHtml(OB_FIELDS.slice(0, 6), ob)}</div>
    ${formHtml(OB_FIELDS.slice(6), ob)}
    <button class="btn primary block" type="submit">${isNew ? 'Save new patient' : 'Save changes'}</button></form>`;
  $('#f').addEventListener('submit', async (e) => {
    e.preventDefault();
    const d = collect($('#f'), TABLES.patients.fields);
    const o = collect($('#f'), OB_FIELDS);
    if (!d.full_name) return toast('Patient full name is required.', 'error');
    if (d.dob && d.dob > today()) return toast('Date of birth cannot be in the future.', 'error');
    if ((o.para || 0) + (o.abortions || 0) > (o.gravida || 0) && (o.gravida || 0) > 0 &&
        !(await confirmSheet('Check obstetric history', 'Para + abortions is greater than gravida. Save anyway?'))) return;
    if (isNew) {
      const ph = String(d.phone || '').replace(/\s/g, '');
      const dup = DB.all('patients').filter((x) => (ph && String(x.phone || '').replace(/\s/g, '') === ph) ||
        (String(x.full_name || '').trim().toLowerCase() === d.full_name.toLowerCase() && (x.dob || '') === (d.dob || '')));
      if (dup.length && !(await confirmSheet('Possible duplicate', 'Similar patient(s) already registered:\n' +
        dup.slice(0, 5).map((x) => `• ${x.full_name} (${x.phone || 'no phone'}) ${idLabel(x)}`).join('\n') + '\n\nRegister as a NEW patient anyway?'))) return;
    }
    for (const k of ['gravida', 'para', 'abortions', 'living', 'previous_cs', 'previous_vaginal_births']) o[k] = o[k] || 0;
    const pu = await DB.save('patients', d, isNew ? null : u);
    await DB.save('ob_history', Object.assign(o, { patient_id: pu }), 'ob-' + pu);
    syncSoon();
    toast(isNew ? 'Patient registered.' : 'Patient updated.', 'ok');
    go(`#/p/${pu}/summary`);
  });
}

// =========================================================== patient page
const PTABS = [['summary', 'Summary'], ['preg', 'Pregnancy'], ['gyn', 'Gynae'], ['fert', 'Fertility'], ['rx', '℞']];

function patientPage(pu, tab) {
  const p = patient(pu);
  if (!p) { toast('This patient is no longer on the phone (deleted).'); return go('#/patients'); }
  setTitle(p.full_name, true);
  let body = '';
  if (tab === 'summary') {
    const ob = obOf(pu) || {};
    body = `<div class="card">${kvTable([['Date of birth', p.dob], ['Phone', p.phone], ['Address', p.address], ['Blood group', p.blood_group],
      ['Drug allergies', p.allergies], ['Medical history', p.medical_history], ['Surgical history', p.surgical_history],
      ['Family history', p.family_history],
      ['Obstetric formula', `G${ob.gravida || 0} P${ob.para || 0}+${ob.abortions || 0}, living ${ob.living || 0}, previous CS ${ob.previous_cs || 0}`],
      ['Gynaecological history', ob.gyn_history], ['Menstrual history', ob.menstrual_history]])}</div>
      <div class="btns"><a class="btn" href="#/patient-edit/${pu}">✎ Edit details</a><button class="btn" id="psum">🖨 Print summary</button></div>
      <button class="btn danger block" id="pdel">Delete patient (with all records)</button>`;
  } else if (tab === 'preg') {
    const pregs = pregsOf(pu);
    body = `<a class="btn primary block" href="#/preg-edit/new?patient=${pu}">＋ New pregnancy</a>
      <div class="list">${pregs.map((g) => { const ga = g.status === 'Ongoing' ? pregGa(g) : null;
        return `<a class="row" href="#/preg/${g.uuid}"><div><b>Pregnancy #${esc(nz(g.pregnancy_number, '?'))} — ${esc(g.status || '')}</b>
        <small>${esc(g.dating_method || 'LMP')} · EDD ${esc(g.edd || '—')}${ga !== null ? ` · GA ${esc(C.gaText(ga))}` : ''} · ${visitsOf(g.uuid).length} visit(s)</small></div>
        <span class="chev">›</span></a>`; }).join('') || '<p class="muted">No pregnancies recorded.</p>'}</div>`;
  } else if (tab === 'gyn') {
    const vis = DB.where('gynaecology_visits', 'patient_id', pu).sort(byDesc('visit_date'));
    const cases = DB.where('gynaecology_cases', 'patient_id', pu).sort(byDesc('case_date'));
    body = `<div class="btns"><a class="btn primary" href="#/edit/gynaecology_visits/new?parent=${pu}">＋ Gynae visit</a>
      <a class="btn" href="#/edit/gynaecology_cases/new?parent=${pu}">＋ Case</a></div>
      <h2 class="sec">Visits</h2><div class="list">${vis.map((v) => `<a class="row" href="#/gv/${v.uuid}"><div><b>${esc(v.visit_date || '')} — ${esc(v.visit_type || '')}</b>
        <small>${esc((v.diagnosis || v.presenting_complaints || '').slice(0, 80))}${v.next_follow_up ? ` · next ${esc(v.next_follow_up)}` : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>
      <h2 class="sec">Cases</h2><div class="list">${cases.map((c) => `<a class="row" href="#/case/${c.uuid}"><div><b>${esc(c.case_title || '')}</b>
        <small>${esc(c.case_date || '')} · ${esc(c.status || '')} · ${DB.where('gyn_case_interventions', 'case_id', c.uuid).length} intervention(s)</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>`;
  } else if (tab === 'fert') {
    const ov = DB.where('ovulation_cycles', 'patient_id', pu).sort(byDesc('cycle_date'));
    const ivf = DB.where('ivf_cycles', 'patient_id', pu).sort(byDesc('cycle_date'));
    body = `<div class="btns"><a class="btn primary" href="#/edit/ovulation_cycles/new?parent=${pu}">＋ Ovulation cycle</a>
      <a class="btn primary" href="#/edit/ivf_cycles/new?parent=${pu}">＋ IVF/ICSI cycle</a></div>
      <h2 class="sec">Ovulation monitoring</h2><div class="list">${ov.map((c) => `<a class="row" href="#/ov/${c.uuid}"><div><b>${esc(c.cycle_date || '')} ${c.cycle_number ? '· cycle ' + esc(c.cycle_number) : ''}</b>
        <small>${esc(c.protocol || c.indication || '')} · ${DB.where('follicle_scans', 'cycle_id', c.uuid).length} scan(s)${c.outcome ? ' · ' + esc(c.outcome) : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>
      <h2 class="sec">IVF / ICSI</h2><div class="list">${ivf.map((c) => `<a class="row" href="#/ivf/${c.uuid}"><div><b>${esc(c.cycle_code || 'Cycle')} — ${esc(c.treatment_type || '')}</b>
        <small>${esc(c.cycle_date || '')} · ${esc(c.status || '')} · oocytes ${esc(nz(c.oocytes_retrieved))} / MII ${esc(nz(c.mature_mii))}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>`;
  } else if (tab === 'rx') {
    const list = DB.where('prescriptions', 'patient_id', pu).sort((a, b) => String(b.rx_date).localeCompare(String(a.rx_date)) || String(b.created_at).localeCompare(String(a.created_at)));
    body = `<a class="btn primary block" href="#/rx/${pu}?src=general">℞ New prescription</a>
      <div class="list">${list.map((r) => `<a class="row" href="#/rxv/${r.uuid}"><div><b>${esc(r.rx_date || '')}</b>
        <small>${esc(rxBrands(r).slice(0, 90))}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">No prescriptions yet.</p>'}</div>`;
  }
  view.innerHTML = bannerHtml(pu) + `<nav class="ptabs">${PTABS.map(([k, l]) => `<a href="#/p/${pu}/${k}" class="${k === tab ? 'on' : ''}">${l}</a>`).join('')}</nav>` + body;
  if (tab === 'summary') {
    $('#psum').onclick = () => printPatientSummary(pu);
    $('#pdel').onclick = () => deleteRecord('patients', pu, 'this patient and ALL her records', '#/patients');
  }
}

function rxBrands(r) { try { return JSON.parse(r.items_json || '[]').map((i) => i.brand).join(', '); } catch (e) { return ''; } }

async function deleteRecord(t, u, what, after) {
  const ok = await sheet({ title: 'Delete', html: `<p>Delete ${esc(what)}?</p><p class="muted">On the clinic computer it goes to the Recycle Bin, where it can be restored.</p>`,
    buttons: [['Cancel', false, ''], ['Delete', true, 'danger']] });
  if (!ok) return;
  const n = await DB.remove(t, u);
  syncSoon();
  toast(`${n} record(s) deleted.`, 'ok');
  if (after) go(after); else history.back();
}

// =========================================================== pregnancy
function pregnancyForm(u, pu) {
  const isNew = u === 'new';
  const g = isNew ? {} : DB.get('pregnancies', u);
  if (!g) return history.back();
  pu = pu || g.patient_id;
  const p = patient(pu) || {};
  setTitle(isNew ? 'New pregnancy' : `Pregnancy #${g.pregnancy_number || ''}`, true);
  const num = isNew ? Math.max(0, ...pregsOf(pu).map((x) => Number(x.pregnancy_number) || 0)) + 1 : g.pregnancy_number;
  const bg = String(p.blood_group || '');
  const abo = isNew ? (bg ? bg.replace(/[+-]$/, '') : '') : (g.blood_group || '');
  const rh = isNew ? (bg.endsWith('-') ? 'Negative (-)' : bg ? 'Positive (+)' : '') : (g.rh_status || '');
  const hasScan = !!g.dating_scan_date;
  const sgd = Number(g.dating_scan_ga_days) || 0;
  view.innerHTML = bannerHtml(pu) + `<form id="f" class="card form">
    <label class="field"><span>Pregnancy number</span><input name="pregnancy_number" type="number" inputmode="numeric" value="${esc(num)}"></label>
    <label class="field"><span>Last menstrual period (leave empty if unknown)</span><input name="lmp" type="date" value="${esc(g.lmp || '')}"></label>
    <label class="check"><input type="checkbox" id="hasScan" ${hasScan ? 'checked' : ''}> Dating ultrasound available</label>
    <div id="scanBox" ${hasScan ? '' : 'hidden'}>
      <label class="field"><span>Ultrasound date</span><input name="scan_date" type="date" value="${esc(g.dating_scan_date || today())}"></label>
      <div class="grid2"><label class="field"><span>GA at scan — weeks</span><input name="sw" type="number" inputmode="numeric" value="${hasScan ? Math.floor(sgd / 7) : ''}"></label>
      <label class="field"><span>days</span><input name="sd" type="number" inputmode="numeric" value="${hasScan ? sgd % 7 : ''}"></label></div></div>
    <div class="result" id="dating"></div>
    ${formHtml([['status', 'Status', 'select', PREG_STATUS], ['blood_group', 'ABO group', 'select', ['', 'A', 'B', 'AB', 'O']],
      ['rh_status', 'Rh factor', 'select', ['', 'Positive (+)', 'Negative (-)']], ['notes', 'Notes', 'area']],
      { status: g.status || 'Ongoing', blood_group: abo, rh_status: rh, notes: g.notes })}
    <button class="btn primary block" type="submit">Save pregnancy</button></form>`;
  const f = $('#f');
  const calc = () => {
    const scan = $('#hasScan').checked;
    $('#scanBox').hidden = !scan;
    const lmp = f.lmp.value || null;
    const sdays = scan ? (Number(f.sw.value) || 0) * 7 + (Number(f.sd.value) || 0) : null;
    const r = C.chooseDating(lmp, scan ? f.scan_date.value : null, sdays);
    if (!r.start) { $('#dating').innerHTML = 'Enter LMP and/or a dating ultrasound.'; return null; }
    const ga = C.gaDaysOn(r.start);
    let warn = '';
    if (ga < 0) warn = '<div class="bad">The dating gives a future date — check entries.</div>';
    else if (ga > C.MAX_GA_DAYS && f.status.value === 'Ongoing') warn = '<div class="bad">GA today exceeds 44 weeks — for a past pregnancy choose another status.</div>';
    $('#dating').innerHTML = `${ga >= 0 && ga <= C.MAX_GA_DAYS ? `<b>GA today:</b> ${C.gaText(ga)}<br>` : ''}<b>EDD:</b> ${C.addDays(r.start, C.DAYS_TO_TERM)}<br>
      <b>Method:</b> ${esc(r.method)}<br><small>${esc(r.note)}</small>${warn}`;
    return { r, ga, scan, sdays };
  };
  f.addEventListener('input', calc); $('#hasScan').addEventListener('change', calc); calc();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const x = calc();
    if (!x) return toast('Enter the LMP or a dating ultrasound.', 'error');
    if (x.scan && !(x.sdays > 0)) return toast('Enter the gestational age measured at the ultrasound.', 'error');
    if (x.scan && f.scan_date.value > today()) return toast('The ultrasound date cannot be in the future.', 'error');
    const status = f.status.value;
    if (x.ga < 0) return toast('The dating information gives a date in the future.', 'error');
    if (status === 'Ongoing' && x.ga > C.MAX_GA_DAYS) return toast('An ongoing pregnancy cannot be beyond 44 weeks.', 'error');
    if (status === 'Ongoing') {
      const other = pregsOf(pu).find((y) => y.status === 'Ongoing' && y.uuid !== u);
      if (other && !(await confirmSheet('Ongoing pregnancy exists', `Pregnancy #${other.pregnancy_number} is still marked Ongoing. Save another ongoing pregnancy?`))) return;
    }
    const d = { patient_id: pu, pregnancy_number: Number(f.pregnancy_number.value) || 1, lmp: f.lmp.value || null,
      edd: C.addDays(x.r.start, C.DAYS_TO_TERM), status, dating_method: x.r.method, dating_note: x.r.note,
      dating_scan_date: x.scan ? f.scan_date.value : null, dating_scan_ga_days: x.scan ? x.sdays : null,
      blood_group: f.blood_group.value || null, rh_status: f.rh_status.value || null, notes: f.notes.value.trim() || null };
    const gu = await DB.save('pregnancies', d, isNew ? null : u);
    syncSoon();
    toast('Pregnancy saved.', 'ok');
    go(`#/preg/${gu}`);
  });
}

function pregnancyPage(gu) {
  const g = DB.get('pregnancies', gu);
  if (!g) { toast('This pregnancy was deleted.'); return history.back(); }
  const pu = g.patient_id;
  setTitle(`Pregnancy #${g.pregnancy_number || ''}`, true);
  const ga = g.status === 'Ongoing' ? pregGa(g) : null;
  const vis = visitsOf(gu);
  const del = deliveryOf(gu);
  const babies = del ? DB.where('neonates', 'delivery_id', del.uuid).sort((a, b) => (a.baby_number || 0) - (b.baby_number || 0)) : [];
  view.innerHTML = bannerHtml(pu) + `<div class="card">
    ${kvTable([['Status', g.status], ['Dating', g.dating_method || 'LMP'], ['LMP', g.lmp], ['EDD', g.edd], ['GA today', ga !== null ? C.gaText(ga) : '—'],
      ['ABO / Rh', `${g.blood_group || '—'} ${g.rh_status || ''}`], ['Notes', g.notes]])}
    <div class="btns"><a class="btn" href="#/preg-edit/${gu}">✎ Edit</a><button class="btn danger" id="gdel">Delete</button></div></div>
    <div class="btns"><a class="btn primary" href="#/edit/visits/new?parent=${gu}">＋ Antenatal visit</a>
      <a class="btn" href="#/rx/${pu}?src=antenatal">℞ Prescription</a></div>
    <h2 class="sec">Antenatal visits (${vis.length})</h2>
    <div class="list">${vis.map((v) => { const [s, d] = v.bp_systolic ? [v.bp_systolic, v.bp_diastolic] : C.parseBp(v.bp); const cat = C.bpCategory(s, d);
      return `<a class="row" href="#/visit/${v.uuid}"><div><b>${esc(v.visit_date || '')} · ${esc(v.gestational_age || '')}</b>
      <small><span class="${cat ? 'bad' : ''}">BP ${esc(s ? `${s}/${d}` : '—')}</span>${v.weight ? ` · ${esc(v.weight)} kg` : ''}${v.estimated_fetal_weight ? ` · EFW ${esc(v.estimated_fetal_weight)} g` : ''}${v.assessment ? ' · ' + esc(String(v.assessment).slice(0, 60)) : ''}${v.next_visit ? ` · next ${esc(v.next_visit)}` : ''}</small></div><span class="chev">›</span></a>`; }).join('') || '<p class="muted">No visits yet.</p>'}</div>
    <h2 class="sec">Delivery</h2>
    ${del ? `<div class="card">${kvTable([['Date', del.delivery_datetime], ['Mode', del.mode], ['Indication', del.indication], ['GA', del.gestational_age],
      ['Babies', del.number_of_babies || 1], ['Birth weight (g)', del.birth_weight], ['Apgar', `${nz(del.apgar_1)} / ${nz(del.apgar_5)}`],
      ['Robson', del.robson_subgroup ? `Group ${del.robson_subgroup}` : (del.robson_status || '—')]])}
      <a class="btn block" href="#/delivery/${gu}">✎ Edit delivery</a>
      ${Number(del.number_of_babies) > 1 ? `<h3 class="sub">Additional babies</h3><div class="list">${babies.map((b) => `<a class="row" href="#/edit/neonates/${b.uuid}"><div><b>Baby ${esc(b.baby_number)}</b>
        <small>${esc(b.sex || '')} · ${esc(nz(b.birth_weight_g))} g · Apgar ${esc(nz(b.apgar_1))}/${esc(nz(b.apgar_5))} · ${esc(b.outcome || '')}</small></div><span class="chev">›</span></a>`).join('')}</div>
        <a class="btn block" href="#/edit/neonates/new?parent=${del.uuid}">＋ Add baby</a>` : ''}</div>`
      : `<a class="btn block" href="#/delivery/${gu}">＋ Record delivery</a>`}`;
  $('#gdel').onclick = () => deleteRecord('pregnancies', gu, 'this pregnancy (with its visits and delivery)', `#/p/${pu}/preg`);
}

function visitView(vu) {
  const v = DB.get('visits', vu);
  if (!v) return history.back();
  const g = DB.get('pregnancies', v.pregnancy_id) || {};
  setTitle(`Visit ${v.visit_date || ''}`, true);
  const pairs = [['Visit date', v.visit_date], ['Gestational age', v.gestational_age], ['Blood pressure', v.bp], ['Weight (kg)', v.weight],
    ['Fundal height', v.fundal_height], ['Fetal heart rate', v.fetal_heart_rate], ['Estimated fetal weight (g)', v.estimated_fetal_weight], ['Presentation', v.presentation], ['Complaints', v.complaints],
    ['Investigations', v.investigations], ['Ultrasound', v.ultrasound], ['Medications', v.medications], ['Assessment', v.assessment],
    ['Plan', v.plan], ['Next visit', v.next_visit]];
  view.innerHTML = bannerHtml(g.patient_id) + `<div class="card">${kvTable(pairs)}</div>
    <div class="btns"><a class="btn" href="#/edit/visits/${vu}">✎ Edit</a><a class="btn" href="#/rx/${g.patient_id}?src=antenatal&visit=${vu}">℞ Prescription</a>
    <button class="btn" id="vp">🖨 Print</button></div><button class="btn danger block" id="vd">Delete visit</button>`;
  $('#vd').onclick = () => deleteRecord('visits', vu, 'this antenatal visit');
  $('#vp').onclick = () => {
    const p = patient(g.patient_id) || {};
    let body = kvTable(pairs.filter(([k]) => k !== 'Medications').concat([['EDD', g.edd]]));
    if (v.medications) body += `<h4>Medications (Rx)</h4><p dir="auto">${esc(v.medications).replace(/\n/g, '<br>')}</p>`;
    printDoc(`Antenatal visit — pregnancy #${g.pregnancy_number || ''}`, patientLine(p), body);
  };
}

function patientLine(p) {
  const age = C.ageYears(p.dob);
  return `<b>${esc(p.full_name)}</b> &nbsp; ${esc(idLabel(p))}${age !== null ? ` &nbsp; Age ${age}` : ''}`;
}

function deliveryForm(gu) {
  const g = DB.get('pregnancies', gu);
  if (!g) return history.back();
  const pu = g.patient_id;
  const existing = deliveryOf(gu);
  const ob = obOf(pu) || {};
  const d = existing ? Object.assign({}, existing) : { mode: 'Vaginal birth', delivery_datetime: today(), number_of_babies: 1,
    robson_para: ob.para !== undefined && ob.para !== null ? Number(ob.para) : null,
    robson_previous_cs: ob.previous_cs === undefined || ob.previous_cs === null ? 'Unknown' : (Number(ob.previous_cs) === 0 ? 'No' : Number(ob.previous_cs) === 1 ? 'Yes — one' : 'Yes — two or more'),
    robson_multiple: 'Singleton', robson_presentation: 'Unknown', robson_labor_onset: 'Unknown' };
  if (d.robson_previous_cs === 'Yes') d.robson_previous_cs = 'Yes — one';
  if (!existing) { const ga = pregGa(g, d.delivery_datetime); if (ga !== null) d.robson_ga_weeks = Math.floor(ga / 7); }
  const fields = TABLES.deliveries.fields;
  setTitle(existing ? 'Edit delivery' : 'Record delivery', true);
  view.innerHTML = bannerHtml(pu) + `${existing ? '<div class="note warn">A delivery is already recorded — saving will update it.</div>' : ''}
    <form id="f" class="card form">${formHtml(fields.slice(0, 10), d)}<h3 class="sub">Robson classification — status at admission</h3>
    <p class="muted small">Para and previous CS are pre-filled from the obstetric history — verify they reflect the situation BEFORE this birth.</p>
    ${formHtml(fields.slice(10), d)}<div class="result" id="rob"></div><div id="robw"></div>
    <button class="btn primary block" type="submit">Save delivery</button></form>`;
  const f = $('#f');
  const calc = () => {
    const v = collect(f, fields);
    if (Number(v.number_of_babies) > 1 && f.robson_multiple.value !== 'Multiple') f.robson_multiple.value = 'Multiple';
    const r2 = C.calculateRobson(v.robson_para, v.robson_previous_cs, f.robson_multiple.value, v.robson_presentation, v.robson_ga_weeks, v.robson_labor_onset);
    $('#rob').innerHTML = r2[0] ? `<b>Robson Group ${esc(r2[1])}</b>: ${esc(r2[2])}` : esc(r2[2]);
    const w = C.robsonWarnings(v.mode, v.robson_labor_onset, v.robson_previous_cs,
      ob.previous_cs === undefined || ob.previous_cs === null ? null : Number(ob.previous_cs),
      existing || ob.para === undefined || ob.para === null ? null : Number(ob.para), v.robson_para === null ? -1 : v.robson_para);
    if (Number(v.number_of_babies) > 1 && f.robson_multiple.value !== 'Multiple') w.push("More than one baby recorded but 'Number of fetuses' is not Multiple.");
    $('#robw').innerHTML = w.map((x) => `<div class="note warn">⚠ ${esc(x)}</div>`).join('');
    return { v, r: r2, w };
  };
  f.addEventListener('input', calc); f.addEventListener('change', calc); calc();
  f.addEventListener('submit', async (e) => {
    e.preventDefault();
    const { v, r, w } = calc();
    if (w.length && !(await confirmSheet('Please check', w.map((x) => '• ' + x).join('\n') + '\n\nSave anyway?'))) return;
    const ga = pregGa(g, v.delivery_datetime);
    Object.assign(v, { pregnancy_id: gu, robson_multiple: f.robson_multiple.value, robson_group: r[0], robson_subgroup: r[1],
      robson_status: r[0] ? 'Classified' : 'Unclassified', gestational_age: ga !== null ? C.gaText(ga) : (existing && existing.gestational_age) || null,
      robson_para: v.robson_para === null ? -1 : v.robson_para, robson_ga_weeks: v.robson_ga_weeks || 0, number_of_babies: v.number_of_babies || 1 });
    await DB.save('deliveries', v, 'del-' + gu);
    if (g.status === 'Ongoing') await DB.save('pregnancies', { status: 'Completed' }, gu);
    syncSoon();
    toast('Delivery saved. ' + r[2], 'ok');
    if ((v.number_of_babies || 1) > 1) toast('Add the details of baby 2+ under Additional babies.');
    go(`#/preg/${gu}`);
  });
}

// =========================================================== gynaecology
function gynVisitView(u) {
  const v = DB.get('gynaecology_visits', u);
  if (!v) return history.back();
  setTitle(`Gynae visit ${v.visit_date || ''}`, true);
  const pairs = [['Visit date', v.visit_date], ['Visit type', v.visit_type], ['Presenting complaints', v.presenting_complaints],
    ['Menstrual history', v.menstrual_history], ['LMP', v.lmp], ['Examination', v.examination_findings], ['Investigations', v.investigations],
    ['Diagnosis', v.diagnosis], ['Treatment', v.treatment], ['Follow-up plan', v.follow_up_plan], ['Next follow-up', v.next_follow_up]];
  view.innerHTML = bannerHtml(v.patient_id) + `<div class="card">${kvTable(pairs)}</div>
    <div class="btns"><a class="btn" href="#/edit/gynaecology_visits/${u}">✎ Edit</a><a class="btn" href="#/rx/${v.patient_id}?src=gyn&gvisit=${u}">℞ Prescription</a>
    <button class="btn" id="vp">🖨 Print</button></div>
    <a class="btn block" href="#/edit/gynaecology_cases/new?parent=${v.patient_id}&visit=${u}">＋ Open a case from this visit</a>
    <button class="btn danger block" id="vd">Delete visit</button>`;
  $('#vd').onclick = () => deleteRecord('gynaecology_visits', u, 'this gynaecology visit');
  $('#vp').onclick = () => {
    let body = kvTable(pairs.filter(([k]) => k !== 'Treatment'));
    if (v.treatment) body += `<h4>Treatment (Rx)</h4><p dir="auto">${esc(v.treatment).replace(/\n/g, '<br>')}</p>`;
    printDoc('Gynaecology consultation', patientLine(patient(v.patient_id) || {}), body);
  };
}

function casePage(u) {
  const c = DB.get('gynaecology_cases', u);
  if (!c) return history.back();
  setTitle(c.case_title || 'Case', true);
  const items = DB.where('gyn_case_interventions', 'case_id', u).sort(byDesc('intervention_date'));
  const ov = c.originating_visit_id ? DB.get('gynaecology_visits', c.originating_visit_id) : null;
  view.innerHTML = bannerHtml(c.patient_id) + `<div class="card">${kvTable([['Case date', c.case_date], ['Status', c.status], ['Diagnosis', c.diagnosis],
    ['Assessment', c.assessment], ['From visit', ov ? `${ov.visit_date} — ${ov.visit_type || ''}` : '—'], ['Final outcome', c.final_outcome],
    ['Closure date', c.closure_date], ['Notes', c.notes]])}
    <div class="btns"><a class="btn" href="#/edit/gynaecology_cases/${u}">✎ Edit / close case</a><button class="btn danger" id="cd">Delete</button></div></div>
    <a class="btn primary block" href="#/edit/gyn_case_interventions/new?parent=${u}">＋ Treatment / intervention</a>
    <h2 class="sec">Treatment pathway</h2><div class="list">${items.map((i) => `<a class="row" href="#/edit/gyn_case_interventions/${i.uuid}"><div>
      <b>${esc(i.intervention_date || '')} — ${esc(i.pathway || '')}</b><small>${esc(i.actual_action || i.planned_action || '')}${i.outcome ? ' · ' + esc(i.outcome) : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None yet.</p>'}</div>`;
  $('#cd').onclick = () => deleteRecord('gynaecology_cases', u, 'this case (with its interventions)', `#/p/${c.patient_id}/gyn`);
}

// =========================================================== fertility
function ovulationPage(u) {
  const c = DB.get('ovulation_cycles', u);
  if (!c) return history.back();
  setTitle('Ovulation cycle', true);
  const scans = DB.where('follicle_scans', 'cycle_id', u).sort((a, b) => String(a.scan_date).localeCompare(String(b.scan_date)));
  view.innerHTML = bannerHtml(c.patient_id) + `<div class="card">${kvTable(TABLES.ovulation_cycles.fields.map(([k, l]) => [l.replace(' *', ''), c[k]]))}
    <div class="btns"><a class="btn" href="#/edit/ovulation_cycles/${u}">✎ Edit / outcome</a><button class="btn danger" id="cd">Delete</button></div></div>
    <a class="btn primary block" href="#/edit/follicle_scans/new?parent=${u}">＋ Folliculometry scan</a>
    <h2 class="sec">Scans</h2><div class="list">${scans.map((s) => `<a class="row" href="#/edit/follicle_scans/${s.uuid}"><div><b>${esc(s.scan_date || '')}${s.cycle_day ? ' · day ' + esc(s.cycle_day) : ''}</b>
      <small>R: ${esc(nz(s.right_follicles))} · L: ${esc(nz(s.left_follicles))} · Endo ${esc(nz(s.endometrial_thickness))} ${esc(s.endometrial_pattern || '')}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">No scans yet.</p>'}</div>`;
  $('#cd').onclick = () => deleteRecord('ovulation_cycles', u, 'this cycle (with its scans)', `#/p/${c.patient_id}/fert`);
}

function ivfPage(u) {
  const c = DB.get('ivf_cycles', u);
  if (!c) return history.back();
  setTitle(c.cycle_code || 'IVF cycle', true);
  const mon = DB.where('ivf_monitoring', 'ivf_cycle_id', u).sort((a, b) => String(a.scan_date).localeCompare(String(b.scan_date)));
  const emb = DB.where('embryos', 'ivf_cycle_id', u).sort((a, b) => String(a.embryo_code).localeCompare(String(b.embryo_code)));
  const tr = DB.where('embryo_transfers', 'ivf_cycle_id', u).sort((a, b) => String(a.transfer_date).localeCompare(String(b.transfer_date)));
  view.innerHTML = bannerHtml(c.patient_id) + `<div class="card">${kvTable(TABLES.ivf_cycles.fields.map(([k, l]) => [l, c[k]]))}
    <div class="btns"><a class="btn" href="#/edit/ivf_cycles/${u}">✎ Edit / status</a><button class="btn danger" id="cd">Delete</button></div></div>
    <h2 class="sec">Stimulation monitoring</h2><div class="list">${mon.map((m) => `<a class="row" href="#/edit/ivf_monitoring/${m.uuid}"><div><b>${esc(m.scan_date || '')}${m.stimulation_day ? ' · day ' + esc(m.stimulation_day) : ''}</b>
      <small>R: ${esc(nz(m.right_follicles))} · L: ${esc(nz(m.left_follicles))}${m.labs ? ' · ' + esc(m.labs) : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>
    <a class="btn block" href="#/edit/ivf_monitoring/new?parent=${u}">＋ Monitoring record</a>
    <h2 class="sec">Embryology lab</h2><div class="list">${emb.map((m) => `<a class="row" href="#/edit/embryos/${m.uuid}"><div><b>${esc(m.embryo_code)} · ${esc(m.development_day || '')} · ${esc(m.grade || '')}</b>
      <small>${esc(m.status || '')}${m.storage_tank ? ` · tank ${esc(m.storage_tank)}/${esc(m.storage_canister || '')}/${esc(m.storage_goblet || '')}/${esc(m.storage_straw || '')}` : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>
    <a class="btn block" href="#/edit/embryos/new?parent=${u}">＋ Embryo</a>
    <h2 class="sec">Transfers & outcome</h2><div class="list">${tr.map((m) => `<a class="row" href="#/edit/embryo_transfers/${m.uuid}"><div><b>${esc(m.transfer_date || '')} · ${esc(m.transfer_type || '')} · ${esc(nz(m.number_transferred))} embryo(s)</b>
      <small>${esc(m.embryo_codes || '')}${m.beta_hcg_result ? ' · β-hCG ' + esc(m.beta_hcg_result) : ''}${m.pregnancy_outcome ? ' · ' + esc(m.pregnancy_outcome) : ''}</small></div><span class="chev">›</span></a>`).join('') || '<p class="muted">None.</p>'}</div>
    <a class="btn block" href="#/edit/embryo_transfers/new?parent=${u}">＋ Transfer</a>`;
  $('#cd').onclick = () => deleteRecord('ivf_cycles', u, 'this IVF cycle (with monitoring, embryos and transfers)', `#/p/${c.patient_id}/fert`);
}

// =========================================================== generic record form
const DEFAULT_DATE_FIELD = { visits: 'visit_date', gynaecology_visits: 'visit_date', gynaecology_cases: 'case_date',
  gyn_case_interventions: 'intervention_date', ovulation_cycles: 'cycle_date', follicle_scans: 'scan_date', ivf_cycles: 'cycle_date',
  ivf_monitoring: 'scan_date', embryo_transfers: 'transfer_date' };

function patientOfRecord(t, rec) {
  let cur = [t, rec];
  for (let i = 0; i < 5 && cur[1]; i++) {
    const [tt, r] = cur;
    if (tt === 'patients') return r.uuid;
    const par = TABLES[tt].parent;
    if (!par) return null;
    cur = [par[1], DB.get(par[1], r[par[0]])];
  }
  return null;
}

function editForm(t, u, parentU) {
  const def = TABLES[t];
  if (!def) return go('#/home');
  const isNew = u === 'new';
  const rec = isNew ? {} : DB.get(t, u);
  if (!rec) return history.back();
  const q = parseHash().q;
  const data = Object.assign({}, rec);
  if (isNew) {
    if (DEFAULT_DATE_FIELD[t]) data[DEFAULT_DATE_FIELD[t]] = today();
    if (t === 'gynaecology_visits') data.visit_type = 'General gynaecology';
    if (t === 'gynaecology_cases') data.status = 'Active';
    if (t === 'ivf_cycles') { data.status = 'In progress'; data.treatment_type = 'ICSI'; }
    if (t === 'neonates') { const n = DB.where('neonates', 'delivery_id', parentU).length; data.baby_number = Math.max(2, n + 2); data.outcome = 'Live birth'; data.nicu_admission = 'No'; }
    if (t === 'embryo_transfers') data.number_transferred = 1;
  }
  if (t === 'visits' && (data.bp_systolic === undefined || data.bp_systolic === null) && data.bp) [data.bp_systolic, data.bp_diastolic] = C.parseBp(data.bp);
  const parentId = isNew ? parentU : rec[def.parent ? def.parent[0] : ''];
  const pu = t === 'rx_templates' ? null : (isNew ? patientOfRecord(def.parent[1], DB.get(def.parent[1], parentU)) : patientOfRecord(t, rec));
  setTitle(`${isNew ? 'New' : 'Edit'} ${def.label.toLowerCase()}`, true);
  let extra = '';
  if (t === 'visits') extra = '<div class="result" id="gaBox"></div>';
  view.innerHTML = (pu ? bannerHtml(pu) : '') + `<form id="f" class="card form">${extra}${formHtml(def.fields, data)}
    <button class="btn primary block" type="submit">Save</button>
    ${t === 'visits' ? '<button class="btn block" type="button" id="saveRx">Save & write prescription</button>' : ''}
    ${!isNew && t !== 'rx_templates' ? '<button class="btn danger block" type="button" id="del">Delete</button>' : ''}</form>`;
  const f = $('#f');
  if (t === 'visits') {
    const g = DB.get('pregnancies', parentId);
    const upd = () => { const ga = pregGa(g, f.visit_date.value); $('#gaBox').innerHTML = `<b>Gestational age:</b> ${ga !== null ? C.gaText(ga) : '—'}`;
      const c = C.bpCategory(+f.bp_systolic.value, +f.bp_diastolic.value);
      if (c) $('#gaBox').innerHTML += ` &nbsp; <span class="bad">BP ${c === 'severe' ? 'SEVERE range' : '≥140/90'}</span>`; };
    f.addEventListener('input', upd); upd();
  }
  if ($('#del')) $('#del').onclick = () => deleteRecord(t, u, `this ${def.label.toLowerCase()}`);
  const submit = async (withRx) => {
    const v = collect(f, def.fields);
    const err = await validate(t, v, isNew ? null : rec, parentId);
    if (err === false) return;
    if (err) return toast(err, 'error');
    if (isNew && def.parent) v[def.parent[0]] = parentU;
    if (isNew && t === 'gynaecology_cases' && q.get('visit')) v.originating_visit_id = q.get('visit');
    if (t === 'visits') {
      const g = DB.get('pregnancies', parentId);
      const ga = pregGa(g, v.visit_date);
      v.gestational_age = ga !== null ? C.gaText(ga) : null;
      v.bp = v.bp_systolic ? `${v.bp_systolic}/${v.bp_diastolic}` : null;
    }
    if (t === 'rx_templates' && isNew) v.key = 'custom_' + randomHex(4);
    const nu = await DB.save(t, v, isNew ? null : u);
    syncSoon();
    if (t === 'visits' && C.bpCategory(v.bp_systolic, v.bp_diastolic) === 'severe')
      await alertSheet('Saved — severe-range BP', `BP ${v.bp} is in the severe range: urgent assessment is indicated.`);
    else toast('Saved.', 'ok');
    if (t === 'ivf_cycles' && Number(v.oocytes_retrieved) >= 15)
      await alertSheet('High response', '≥15 oocytes retrieved. Review OHSS risk and consider a freeze-all strategy per your unit protocol.');
    if (withRx) return go(`#/rx/${pu}?src=antenatal&visit=${nu}`);
    history.back();
  };
  f.addEventListener('submit', (e) => { e.preventDefault(); submit(false); });
  if ($('#saveRx')) $('#saveRx').onclick = () => submit(true);
}

async function validate(t, v, rec, parentId) {
  if (t === 'visits') {
    if ((v.bp_systolic === null) !== (v.bp_diastolic === null)) return 'Enter both systolic and diastolic values (or neither).';
    if (v.bp_systolic && v.bp_diastolic >= v.bp_systolic) return 'Diastolic must be lower than systolic.';
    if (v.next_visit && v.visit_date && v.next_visit < v.visit_date) return 'The next visit date is before the visit date.';
    if (!v.visit_date) return 'Visit date is required.';
  }
  if (t === 'gynaecology_visits') {
    if (!v.visit_date) return 'Visit date is required.';
    if (!v.presenting_complaints) return 'Please enter the presenting complaints.';
  }
  if (t === 'gynaecology_cases' && (!v.case_title || !v.case_date)) return 'Case title and date are required.';
  if (t === 'gyn_case_interventions' && !v.intervention_date) return 'Intervention date is required.';
  if (t === 'ovulation_cycles' && !v.cycle_date) return 'Cycle start date is required.';
  if (t === 'ivf_cycles' && v.oocytes_retrieved !== null && v.mature_mii !== null && v.mature_mii > v.oocytes_retrieved)
    return 'Mature (MII) oocytes cannot exceed oocytes retrieved.';
  if (t === 'embryos') {
    if (!v.embryo_code) return 'Enter a unique embryo code.';
    const dup = DB.where('embryos', 'ivf_cycle_id', parentId).find((e) => e.embryo_code === v.embryo_code && (!rec || e.uuid !== rec.uuid));
    if (dup) return 'This embryo code already exists in this cycle.';
  }
  if (t === 'embryo_transfers' && Number(v.number_transferred) > 1 && (!rec || Number(rec.number_transferred) !== Number(v.number_transferred))) {
    const ok = await confirmSheet('Number of embryos', `${v.number_transferred} embryos to be transferred. Elective single-embryo transfer is recommended for most patients (ASRM / ESHRE guidance). Confirm this number is intended and documented?`);
    if (!ok) return false;
  }
  if (t === 'rx_templates' && !(v.condition && v.active_ingredient && v.brand && v.directions))
    return 'Condition, active ingredient, brand and directions are required.';
  return null;
}

// =========================================================== prescriptions
let draft = null;

function rxWriter(pu, q) {
  const p = patient(pu);
  if (!p) return history.back();
  const src = q.get('src') || 'general';
  const ctx = rxContext(pu);
  const templates = DB.all('rx_templates').filter((t) => Number(t.active) !== 0)
    .sort((a, b) => String(b.section).localeCompare(String(a.section)) || (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
  const byKey = Object.fromEntries(templates.map((t) => [t.key, t]));
  const key = `${pu}|${location.hash}`;
  if (!draft || draft.key !== key) draft = { key, items: [], notes: '', section: src === 'antenatal' ? 'obs' : src === 'gyn' ? 'gyn' : '' };
  setTitle('Prescription', true);
  const sugg = RX.suggest(templates, ctx);
  const history_ = DB.where('prescriptions', 'patient_id', pu).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  const makeItem = (t) => {
    const it = { key: t.key, brand: t.brand, active_ingredient: t.active_ingredient, directions: t.directions || '',
      duration_note: t.duration_note || '', avoid_in_pregnancy: t.avoid_in_pregnancy, stop_ga_weeks: t.stop_ga_weeks };
    const stop = RX.stopDateText(ctx, t.stop_ga_weeks);
    if (stop) it.directions += stop;
    return it;
  };
  const info = [];
  if (ctx.ongoing_pregnancy) info.push(`<b>Pregnant — GA ${RX.gaLabel(ctx.ga_days)}</b>`);
  else if (ctx.days_since_delivery !== null && ctx.days_since_delivery <= 42) info.push(`Postpartum day ${ctx.days_since_delivery}`);
  const al = String(ctx.allergies || '').trim();
  if (al && !RX.NO_ALLERGY_WORDS.has(al.toLowerCase())) info.push(`<span class="bad">Allergy: ${esc(al.slice(0, 60))}</span>`);

  const renderAll = () => {
    const warnings = RX.check(draft.items, ctx);
    const danger = warnings.some(([l]) => l === 'danger');
    view.innerHTML = `<div class="card"><b>${esc(p.full_name)}</b> · ${esc(idLabel(p))}${info.length ? '<br>' + info.join(' · ') : ''}</div>
      <h2 class="sec">Suggested for this patient</h2>
      <div class="list">${sugg.map(([k, why]) => { const t = byKey[k]; if (!t) return ''; const clash = RX.allergyHits(ctx.allergies, t);
        const inRx = draft.items.some((i) => i.key === k);
        return `<label class="row sugg ${clash.length ? 'clash' : ''}"><input type="checkbox" data-sugg="${esc(k)}" ${inRx || (!clash.length && !draft.touched) ? 'checked' : ''}>
          <div><b>${esc(t.brand)}</b> — ${esc(t.condition)}<small>why: ${esc(why)}${clash.length ? `<br>⛔ ALLERGY RECORDED (${esc(clash.join(', '))})` : ''}</small></div></label>`; }).join('')
        || '<p class="muted">No automatic suggestion — choose from the templates below.</p>'}</div>
      ${sugg.length ? '<button class="btn block" id="addSugg">Add ticked suggestions ↓</button>' : ''}
      <h2 class="sec">Prescription</h2>
      <div id="items">${draft.items.map((it, i) => `<div class="card rxitem" data-i="${i}">
        <div class="grid2"><label class="field"><span>Brand</span><input data-f="brand" value="${esc(it.brand)}"></label>
        <label class="field"><span>Active ingredient</span><input data-f="active_ingredient" value="${esc(it.active_ingredient)}"></label></div>
        <label class="field"><span>Directions (printed)</span><textarea data-f="directions" dir="rtl" rows="2">${esc(it.directions)}</textarea></label>
        <label class="field"><span>Duration</span><input data-f="duration_note" dir="auto" value="${esc(it.duration_note)}"></label>
        <button class="btn small danger" data-rm="${i}">Remove</button></div>`).join('') || '<p class="muted">No items yet.</p>'}</div>
      <div class="warnbox ${!draft.items.length ? '' : warnings.length ? (danger ? 'danger' : 'warn') : 'ok'}">${!draft.items.length ? 'Add items from the suggestions or the templates.'
        : warnings.length ? warnings.map(([l, m]) => `${{ danger: '⛔', warn: '⚠', info: 'ℹ' }[l]} ${esc(m)}`).join('<br>') : '✓ No safety alerts for this patient\'s recorded allergies, pregnancy status and history.'}</div>
      ${draft.items.some((i) => String(i.active_ingredient).toLowerCase().includes('(iv)')) ? '<button class="btn block" id="ganz">IV iron dose calculator (Ganzoni)</button>' : ''}
      <label class="field"><span>Notes / advice (printed)</span><input id="notes" dir="rtl" value="${esc(draft.notes)}"></label>
      <div class="btns"><button class="btn primary" id="save">Save</button><button class="btn primary" id="savep">Save & print</button></div>
      <h2 class="sec">Add from templates</h2>
      <div class="search-row"><input id="tq" type="search" placeholder="Search condition, brand or ingredient"></div>
      <div class="seg"><button data-sec="" class="${draft.section === '' ? 'on' : ''}">All</button><button data-sec="obs" class="${draft.section === 'obs' ? 'on' : ''}">Pregnancy</button><button data-sec="gyn" class="${draft.section === 'gyn' ? 'on' : ''}">Gynaecology</button></div>
      <div class="list" id="tlist"></div>
      ${history_.length ? `<h2 class="sec">Copy a previous prescription</h2><div class="list">${history_.slice(0, 10).map((r) => `<button class="row" data-copy="${r.uuid}"><div><b>${esc(r.rx_date)}</b><small>${esc(rxBrands(r).slice(0, 80))}</small></div><span class="chev">＋</span></button>`).join('')}</div>` : ''}
      <p class="muted small">Suggestions and checks are decision support — review every item before saving.</p>`;
    const fillT = () => {
      const qq = ($('#tq').value || '').toLowerCase();
      $('#tlist').innerHTML = templates.filter((t) => (!draft.section || t.section === draft.section) &&
        (!qq || `${t.condition} ${t.brand} ${t.active_ingredient}`.toLowerCase().includes(qq))).slice(0, 80)
        .map((t) => `<button class="row" data-add="${esc(t.key)}"><div><b>${esc(t.brand)}</b><small>${esc(t.condition)} · ${esc(t.active_ingredient)}</small></div><span class="chev">＋</span></button>`).join('');
    };
    fillT();
    $('#tq').addEventListener('input', fillT);
    $$('.seg button').forEach((b) => b.onclick = () => { draft.section = b.dataset.sec; renderAll(); });
    view.onclick = async (e) => {
      const add = e.target.closest('[data-add]');
      if (add) { const t = byKey[add.dataset.add]; if (t && !draft.items.some((i) => i.key === t.key)) { draft.items.push(makeItem(t)); renderAll(); toast(`${t.brand} added.`); } return; }
      const rm = e.target.closest('[data-rm]');
      if (rm) { draft.items.splice(+rm.dataset.rm, 1); renderAll(); return; }
      const cp = e.target.closest('[data-copy]');
      if (cp) {
        const r = DB.get('prescriptions', cp.dataset.copy);
        for (const it of JSON.parse(r.items_json || '[]')) {
          if (draft.items.some((i) => i.brand === it.brand)) continue;
          const t = byKey[it.key];
          if (t) { const n = makeItem(t); n.directions = it.directions || n.directions; n.duration_note = it.duration_note || n.duration_note; draft.items.push(n); }
          else draft.items.push(it);
        }
        if (r.notes && !draft.notes) draft.notes = r.notes;
        renderAll(); return;
      }
      if (e.target.id === 'addSugg') {
        draft.touched = true;
        $$('[data-sugg]').forEach((cb) => { if (cb.checked && !draft.items.some((i) => i.key === cb.dataset.sugg)) draft.items.push(makeItem(byKey[cb.dataset.sugg])); });
        renderAll(); return;
      }
      if (e.target.id === 'ganz') return ganzoniSheet(ctx, renderAll);
      if (e.target.id === 'save' || e.target.id === 'savep') return saveRx(e.target.id === 'savep');
    };
    view.oninput = (e) => {
      const card = e.target.closest('.rxitem');
      if (card && e.target.dataset.f) { draft.items[+card.dataset.i][e.target.dataset.f] = e.target.value; const w = RX.check(draft.items, ctx);
        const box = $('.warnbox'); const dz = w.some(([l]) => l === 'danger');
        box.className = `warnbox ${w.length ? (dz ? 'danger' : 'warn') : 'ok'}`;
        box.innerHTML = w.length ? w.map(([l, m]) => `${{ danger: '⛔', warn: '⚠', info: 'ℹ' }[l]} ${esc(m)}`).join('<br>') : '✓ No safety alerts.'; }
      if (e.target.id === 'notes') draft.notes = e.target.value;
      if (e.target.dataset.sugg !== undefined) draft.touched = true;
    };
  };

  const saveRx = async (print) => {
    if (!draft.items.length) return toast('The prescription has no items.', 'error');
    if (draft.items.some((i) => !(i.brand && i.directions))) return toast('Every item needs a brand and directions.', 'error');
    const warnings = RX.check(draft.items, ctx);
    const danger = warnings.filter(([l]) => l === 'danger').map(([, m]) => m);
    if (danger.length && !(await confirmSheet('Safety alerts', 'These alerts are active:\n\n' + danger.map((m) => '• ' + m).join('\n') + '\n\nSave this prescription anyway?', 'Save anyway', true))) return;
    const items = draft.items.map(({ key: k, brand, active_ingredient, directions, duration_note }) => ({ key: k, brand, active_ingredient, directions, duration_note }));
    const g = ongoingPreg(pu);
    const ru = await DB.save('prescriptions', { patient_id: pu, pregnancy_id: ctx.ongoing_pregnancy && g ? g.uuid : null, source: src,
      rx_date: today(), items_json: JSON.stringify(items), notes: draft.notes.trim() || null,
      warnings: warnings.map(([l, m]) => `${l}: ${m}`).join('\n') || null });
    const summary = items.map((i) => `${i.brand} — ${i.directions}`).join('\n');
    const vu = q.get('visit'), gvu = q.get('gvisit');
    if (vu && DB.get('visits', vu)) { const v = DB.get('visits', vu); await DB.save('visits', { medications: (v.medications ? v.medications + '\n' : '') + summary }, vu); }
    if (gvu && DB.get('gynaecology_visits', gvu)) { const v = DB.get('gynaecology_visits', gvu); await DB.save('gynaecology_visits', { treatment: (v.treatment ? v.treatment + '\n' : '') + summary }, gvu); }
    draft = null;
    syncSoon();
    toast('Prescription saved' + (vu || gvu ? ' and copied into the visit.' : '.'), 'ok');
    if (print) printRx(ru);
    go(`#/rxv/${ru}`);
  };
  renderAll();
}

function ganzoniSheet(ctx, done) {
  const target = ctx.ongoing_pregnancy ? 11 : 13;
  sheet({ title: 'IV iron dose — Ganzoni', html: `<div class="form">
    <label class="field"><span>Weight (pre-pregnancy if pregnant), kg</span><input id="gw" type="number" inputmode="decimal" value="70"></label>
    <label class="field"><span>Current Hb, g/dL</span><input id="gh" type="number" inputmode="decimal" step="0.1" value="9"></label>
    <label class="field"><span>Target Hb, g/dL</span><input id="gt" type="number" inputmode="decimal" step="0.1" value="${target}"></label>
    <label class="field"><span>Iron stores, mg</span><input id="gs" type="number" inputmode="numeric" value="500"></label>
    <div class="result" id="gr"></div><p class="muted small">Deficit = weight × (target − Hb) × 2.4 + stores. Check the product leaflet limits.</p></div>`,
    onOpen: (w) => {
      const calc = () => { const tot = RX.ganzoni(+$('#gw', w).value, +$('#gh', w).value, +$('#gt', w).value, +$('#gs', w).value);
        const iv = draft.items.find((i) => String(i.active_ingredient).toLowerCase().includes('(iv)'));
        $('#gr', w).innerHTML = `<b>Total iron deficit: ${tot} mg</b><br><span dir="rtl">${esc(RX.ivIronPlan(iv.active_ingredient, +$('#gw', w).value, tot))}</span>`; };
      w.addEventListener('input', calc); calc();
    },
    buttons: [['Cancel', false, ''], ['Add dose to prescription', (w) => {
      const wt = +$('#gw', w).value, hb = +$('#gh', w).value, tg = +$('#gt', w).value;
      const tot = RX.ganzoni(wt, hb, tg, +$('#gs', w).value);
      for (const it of draft.items.filter((i) => String(i.active_ingredient).toLowerCase().includes('(iv)'))) {
        const base = String(it.directions).split(' | ')[0];
        it.directions = `${base} | ${RX.ivIronPlan(it.active_ingredient, wt, tot)} (Hb ${hb.toFixed(1)} → ${tg.toFixed(1)}، الوزن ${Math.round(wt)} كجم)`;
      }
      return true;
    }, 'primary']] }).then((ok) => { if (ok) done(); });
}

function rxView(u) {
  const r = DB.get('prescriptions', u);
  if (!r) return history.back();
  setTitle(`Prescription ${r.rx_date || ''}`, true);
  const items = JSON.parse(r.items_json || '[]');
  view.innerHTML = bannerHtml(r.patient_id) + `<div class="card">${rxItemsHtml(items, r.notes)}</div>
    ${r.warnings ? `<div class="warnbox warn">Alerts at the time of writing:<br>${esc(r.warnings).replace(/\n/g, '<br>')}</div>` : ''}
    <div class="btns"><button class="btn primary" id="pp">🖨 Print / PDF</button><a class="btn" href="#/rx/${r.patient_id}?src=general">℞ New prescription</a></div>
    <button class="btn danger block" id="pd">Delete prescription</button>`;
  $('#pp').onclick = () => printRx(u);
  $('#pd').onclick = () => deleteRecord('prescriptions', u, 'this prescription', `#/p/${r.patient_id}/rx`);
}

function rxItemsHtml(items, notes) {
  return `<p class="rxsym">&#8478;</p><ol class="rxlist">${items.map((it) => `<li><b>${esc(it.brand)}</b> <small class="muted">(${esc(it.active_ingredient)})</small>
    <div dir="rtl" class="rxdir">${esc(it.directions)}${it.duration_note ? ' — ' + esc(it.duration_note) : ''}</div></li>`).join('')}</ol>
    ${notes ? `<div dir="rtl" class="rxdir"><b>ملاحظات:</b> ${esc(notes)}</div>` : ''}`;
}

function printRx(u) {
  const r = DB.get('prescriptions', u);
  const p = patient(r.patient_id) || {};
  let line = patientLine(p);
  const g = r.pregnancy_id ? DB.get('pregnancies', r.pregnancy_id) : null;
  if (g) { const ga = pregGa(g, r.rx_date); if (ga !== null) line += ` &nbsp; GA ${C.gaText(ga)}`; }
  line += ` &nbsp; Date ${esc(r.rx_date)}`;
  printDoc('Prescription', line, rxItemsHtml(JSON.parse(r.items_json || '[]'), r.notes));
}

function printPatientSummary(pu) {
  const p = patient(pu); const ob = obOf(pu) || {};
  const age = C.ageYears(p.dob);
  let body = '<h4>Demographics & history</h4>' + kvTable([['Date of birth', `${nz(p.dob)}${age !== null ? ` (age ${age})` : ''}`], ['Phone', p.phone],
    ['Address', p.address], ['Blood group', p.blood_group], ['Drug allergies', p.allergies], ['Medical history', p.medical_history],
    ['Surgical history', p.surgical_history], ['Family history', p.family_history],
    ['Obstetric formula', `G${ob.gravida || 0} P${ob.para || 0}+${ob.abortions || 0}, living ${ob.living || 0}, previous CS ${ob.previous_cs || 0}`],
    ['Gynaecological history', ob.gyn_history], ['Menstrual history', ob.menstrual_history]]);
  const pregs = pregsOf(pu);
  if (pregs.length) body += '<h4>Pregnancies</h4>' + kvTable(pregs.map((g) => [`#${g.pregnancy_number}`, `LMP ${nz(g.lmp)} · EDD ${nz(g.edd)} · ${g.dating_method || 'LMP'} · ${g.status}`]));
  const dels = pregs.map((g) => [g, deliveryOf(g.uuid)]).filter(([, d]) => d);
  if (dels.length) body += '<h4>Deliveries</h4>' + kvTable(dels.map(([g, d]) => [`Preg #${g.pregnancy_number}`, `${nz(d.delivery_datetime)} · ${nz(d.mode)} · ${nz(d.birth_weight)} g · Robson ${nz(d.robson_subgroup)}`]));
  const gv = DB.where('gynaecology_visits', 'patient_id', pu).sort(byDesc('visit_date')).slice(0, 15);
  if (gv.length) body += '<h4>Recent gynaecology visits</h4>' + kvTable(gv.map((v) => [v.visit_date, `${nz(v.visit_type)} · ${nz(v.diagnosis)} · ${nz(v.treatment)}`]));
  printDoc('Patient summary', patientLine(p), body);
}

// =========================================================== more
function moreScreen() {
  setTitle('More');
  view.innerHTML = `<div class="list">
    <a class="row" href="#/robson"><div><b>📊 Robson report</b><small>WHO Robson table, CS rates and contributions</small></div><span class="chev">›</span></a>
    <a class="row" href="#/templates"><div><b>℞ Prescription templates</b><small>Edit brands, doses and directions</small></div><span class="chev">›</span></a>
    <a class="row" href="#/sync"><div><b>☁ Sync & security</b><small>Status, sync now, lock, password</small></div><span class="chev">›</span></a>
    <button class="row" id="lockNow"><div><b>🔒 Lock now</b><small>Ask for the password again</small></div></button></div>
    <p class="muted small">Dr. Mustafa Mohammed Abbas Clinic — mobile ${APP_VERSION}. Clinical reminders are decision support only.</p>`;
  $('#lockNow').onclick = () => lockApp();
}

function robsonScreen() {
  setTitle('Robson report', true);
  const from = C.addDays(today(), -365);
  view.innerHTML = `<div class="card form"><div class="grid2"><label class="field"><span>From</span><input id="rf" type="date" value="${from}"></label>
    <label class="field"><span>To</span><input id="rt" type="date" value="${today()}"></label></div></div><div id="rr"></div>`;
  const run = () => {
    const a = $('#rf').value, b = $('#rt').value;
    const dels = DB.all('deliveries').filter((d) => d.delivery_datetime && String(d.delivery_datetime).slice(0, 10) >= a && String(d.delivery_datetime).slice(0, 10) <= b);
    const rep = C.robsonReport(dels.map((d) => [d.robson_group === null || d.robson_group === undefined || d.robson_group === '' ? null : Number(d.robson_group), d.mode]));
    const f1 = (x) => (x === null ? '—' : x.toFixed(1));
    const subs = ['2a', '2b', '4a', '4b', '5.1', '5.2'].map((s) => { const n = dels.filter((d) => d.robson_subgroup === s); const cs = n.filter((d) => d.mode === 'Caesarean section').length; return [s, n.length, cs, n.length ? cs / n.length * 100 : null]; });
    $('#rr').innerHTML = `<div class="card"><b>Women:</b> ${rep.total} · <b>CS:</b> ${rep.cs_total} · <b>CS rate:</b> ${rep.cs_rate.toFixed(1)}% · <b>Unclassified:</b> ${rep.unclassified}</div>
      <div class="tablewrap"><table class="grid"><tr><th>G</th><th>n</th><th>Size %</th><th>CS</th><th>CS rate %</th><th>Abs %</th><th>Rel %</th></tr>
      ${rep.groups.map((g) => `<tr title="${esc(g.description)}"><td>${g.group}</td><td>${g.n}</td><td>${f1(g.size_pct)}</td><td>${g.cs}</td><td>${f1(g.cs_rate)}</td><td>${f1(g.abs_contrib)}</td><td>${f1(g.rel_contrib)}</td></tr>`).join('')}</table></div>
      <div class="tablewrap"><table class="grid"><tr><th>Subgroup</th><th>n</th><th>CS</th><th>CS rate %</th></tr>${subs.map(([s, n, cs, r]) => `<tr><td>${s}</td><td>${n}</td><td>${cs}</td><td>${f1(r)}</td></tr>`).join('')}</table></div>
      <p class="muted small">Abs % = CS in group ÷ all women. Rel % = CS in group ÷ all CS. Groups: ${Object.entries(C.ROBSON_DESCRIPTIONS).map(([k, v]) => `${k} ${esc(v)}`).join('; ')}</p>
      <button class="btn block" id="csv">Export CSV (Excel)</button>`;
    $('#csv').onclick = () => {
      const rows = [['Robson report', a, b], ['Group', 'Description', 'Women', 'Group size %', 'CS', 'CS rate %', 'Absolute contribution %', 'Relative contribution %'],
        ...rep.groups.map((g) => [g.group, g.description, g.n, g.size_pct.toFixed(1), g.cs, g.cs_rate === null ? '' : g.cs_rate.toFixed(1), g.abs_contrib.toFixed(1), g.rel_contrib.toFixed(1)]),
        ['Total', '', rep.total, '', rep.cs_total, rep.cs_rate.toFixed(1)], ['Unclassified', '', rep.unclassified]];
      const csv = '﻿' + rows.map((r) => r.map((c) => `"${String(c).replace(/"/g, '""')}"`).join(',')).join('\r\n');
      const file = new File([csv], `Robson_${a}_${b}.csv`, { type: 'text/csv' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) navigator.share({ files: [file], title: 'Robson report' }).catch(() => {});
      else { const l = document.createElement('a'); l.href = URL.createObjectURL(file); l.download = file.name; l.click(); }
    };
  };
  $('#rf').onchange = run; $('#rt').onchange = run; run();
}

function templatesScreen() {
  setTitle('Prescription templates', true);
  const list = DB.all('rx_templates').sort((a, b) => String(b.section).localeCompare(String(a.section)) || (Number(a.sort_order) || 0) - (Number(b.sort_order) || 0));
  view.innerHTML = `<div class="search-row"><input id="q" type="search" placeholder="Search"></div>
    <a class="btn primary block" href="#/edit/rx_templates/new">＋ New template</a><div class="list" id="tl"></div>
    ${!list.length ? '<p class="muted">The template library arrives from the clinic computer at the first sync.</p>' : ''}`;
  const fill = () => {
    const q = $('#q').value.toLowerCase();
    $('#tl').innerHTML = list.filter((t) => !q || `${t.condition} ${t.brand} ${t.active_ingredient}`.toLowerCase().includes(q)).map((t) =>
      `<a class="row" href="#/edit/rx_templates/${t.uuid}"><div><b>${esc(t.brand)}${Number(t.active) === 0 ? ' (inactive)' : ''}</b>
       <small>${t.section === 'gyn' ? 'Gynae' : 'Pregnancy'} · ${esc(t.condition)}${t.rule ? ' · auto' : ''}</small></div><span class="chev">›</span></a>`).join('');
  };
  $('#q').addEventListener('input', fill); fill();
}

async function syncScreen() {
  setTitle('Sync & security', true);
  const cfg = await DB.getCfg();
  const fmt = (iso) => (iso ? new Date(iso).toLocaleString() : 'never');
  const st = { ok: 'Up to date', syncing: 'Syncing…', offline: 'Offline — changes are saved on the phone and will be sent when online',
    error: 'Could not reach the relay — will retry', off: 'Not connected', idle: '—' }[syncStatus.state] || syncStatus.state;
  view.innerHTML = `<div class="card">${kvTable([['Status', st], ['Last successful sync', fmt(syncStatus.last || cfg.lastSync)],
    ['Changes waiting on this phone', String(DB.S.outboxCount)], ['Records on this phone', String(Array.from(DB.S.meta.values()).filter((m) => !m.del).length)],
    ['Paired with', cfg.desk || '—'], ['This phone', cfg.dev || '—'], ['Problem', syncStatus.error || '—']])}
    <button class="btn primary block" id="sn">⟳ Sync now</button></div>
    <div class="card"><h3 class="sub">Security</h3><p class="muted small">All clinic data on this phone is encrypted. The app locks after 5 minutes without use.
      If the phone is lost, data cannot be read without your phone password.</p>
    <button class="btn block" id="cp">Change phone password</button>
    <button class="btn danger block" id="wipe">Remove all clinic data from this phone</button></div>`;
  $('#sn').onclick = async () => { await syncNow(); syncScreen(); };
  $('#cp').onclick = changePassword;
  $('#wipe').onclick = async () => {
    const typed = await sheet({ title: 'Remove clinic data', html: `<p>This deletes every clinic record and the key from THIS phone. Data on the clinic computer is not affected.
      ${DB.S.outboxCount ? `<br><b class="bad">${DB.S.outboxCount} change(s) have not been sent yet and will be lost.</b>` : ''}</p>
      <label class="field"><span>Type DELETE to confirm</span><input id="wc" autocomplete="off"></label>`,
      buttons: [['Cancel', false, ''], ['Remove', (w) => $('#wc', w).value.trim() === 'DELETE', 'danger']] });
    if (!typed) return;
    stopAutoSync();
    await DB.wipe();
    location.hash = '';
    location.reload();
  };
}

async function changePassword() {
  const res = await sheet({ title: 'Change phone password', html: `<div class="form">
    <label class="field"><span>Current password</span><input id="p0" type="password" autocomplete="current-password"></label>
    <label class="field"><span>New password (at least 8 characters)</span><input id="p1" type="password" autocomplete="new-password"></label>
    <label class="field"><span>Repeat new password</span><input id="p2" type="password" autocomplete="new-password"></label></div>`,
    buttons: [['Cancel', false, ''], ['Change', (w) => [$('#p0', w).value, $('#p1', w).value, $('#p2', w).value], 'primary']] });
  if (!res) return;
  const [p0, p1, p2] = res;
  if (p1.length < 8 || p1 !== p2) return toast('New passwords must match and be at least 8 characters.', 'error');
  try {
    const raw = await unwrapKey(await DB.kvGet('wrap'), p0);
    await DB.kvSet('wrap', await wrapKey(raw, p1));
    raw.fill(0);
    toast('Password changed.', 'ok');
  } catch (e) { toast('Current password is wrong.', 'error'); }
}

// =========================================================== lock / pairing
function showShell(on) {
  $('#shell').hidden = !on;
  $('#gate').hidden = on;
}

function lockApp() {
  stopAutoSync();
  DB.lock();
  draft = null;
  view.innerHTML = '';
  lockScreen();
}

function lockScreen(msg = '') {
  showShell(false);
  $('#gate').innerHTML = `<div class="gate"><img src="assets/clinic-logo.jpg" alt="" class="logo"><h1>Dr. Mustafa Mohammed Abbas Clinic</h1>
    <p class="muted">Obstetrics, Gynaecology & Fertility Clinic</p>
    <form id="lf" class="form"><label class="field"><span>Phone password</span><input id="pw" type="password" autocomplete="current-password" autofocus></label>
    <div class="bad" id="lerr">${esc(msg)}</div><button class="btn primary block" type="submit">Unlock</button></form></div>`;
  $('#lf').addEventListener('submit', async (e) => {
    e.preventDefault();
    $('#lerr').textContent = 'Opening…';
    try {
      await DB.unlock($('#pw').value);
      afterUnlock();
    } catch (err) { $('#lerr').textContent = err.message; $('#pw').value = ''; }
  });
}

function afterUnlock() {
  showShell(true);
  lastActivity = Date.now();
  startAutoSync();
  if (!location.hash || location.hash === '#') location.hash = '#/home'; else render();
}

function welcomeScreen() {
  showShell(false);
  $('#gate').innerHTML = `<div class="gate"><img src="assets/clinic-logo.jpg" alt="" class="logo"><h1>Clinic mobile</h1>
    <p>Pair this phone with the clinic computer once. On the computer open <b>Mobile sync → Show pairing code</b>.</p>
    <button class="btn primary block" id="scan">📷 Scan pairing code</button>
    <details><summary>Paste the code instead</summary><textarea id="code" rows="3" placeholder="CLINICSYNC1:…"></textarea>
    <button class="btn block" id="usecode">Use this code</button></details>
    <div id="cam" hidden><video id="v" playsinline muted></video><button class="btn block" id="stopcam">Cancel</button></div>
    <p class="muted small">If you are on an iPhone, first add this page to the Home Screen (Share → Add to Home Screen) and pair from the Home Screen app.</p></div>`;
  $('#scan').onclick = () => scanQr();
  $('#usecode').onclick = () => choosePassword($('#code').value);
}

let camStream = null;
async function scanQr() {
  if (!window.jsQR) return toast('Scanner not loaded — paste the code instead.', 'error');
  try {
    camStream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
  } catch (e) { return toast('Camera not available — paste the code instead.', 'error'); }
  $('#cam').hidden = false;
  const v = $('#v');
  v.srcObject = camStream; await v.play();
  const cv = document.createElement('canvas');
  const ctx = cv.getContext('2d', { willReadFrequently: true });
  const stop = () => { if (camStream) camStream.getTracks().forEach((t) => t.stop()); camStream = null; $('#cam').hidden = true; };
  $('#stopcam').onclick = stop;
  const tick = () => {
    if (!camStream) return;
    if (v.readyState === v.HAVE_ENOUGH_DATA) {
      cv.width = v.videoWidth; cv.height = v.videoHeight;
      ctx.drawImage(v, 0, 0);
      const img = ctx.getImageData(0, 0, cv.width, cv.height);
      const code = window.jsQR(img.data, img.width, img.height, { inversionAttempts: 'dontInvert' });
      if (code && code.data.startsWith('CLINICSYNC1:')) { stop(); return choosePassword(code.data); }
    }
    requestAnimationFrame(tick);
  };
  tick();
}

async function choosePassword(code) {
  try { DB.parsePairingCode(code); } catch (e) { return toast(e.message, 'error'); }
  const res = await sheet({ title: 'Choose a phone password', html: `<p class="muted small">This password protects the clinic data on this phone. Use at least 8 characters.</p>
    <div class="form"><label class="field"><span>Password</span><input id="p1" type="password" autocomplete="new-password"></label>
    <label class="field"><span>Repeat password</span><input id="p2" type="password" autocomplete="new-password"></label></div>`,
    buttons: [['Cancel', false, ''], ['Pair', (w) => [$('#p1', w).value, $('#p2', w).value], 'primary']] });
  if (!res) return;
  const [p1, p2] = res;
  if (p1.length < 8 || p1 !== p2) { toast('Passwords must match and be at least 8 characters.', 'error'); return choosePassword(code); }
  try {
    await DB.pair(code, p1);
    toast('Paired. Downloading clinic records…', 'ok');
    afterUnlock();
  } catch (e) { toast('Pairing failed: ' + e.message, 'error'); }
}

// =========================================================== boot
function syncDot() {
  const el = $('#syncdot');
  const map = { ok: ['ok', '☁ Synced'], syncing: ['busy', '☁ Syncing'], offline: ['off', '☁ Offline'], error: ['bad', '☁ Retry'], off: ['off', '☁ Off'], idle: ['off', '☁'] };
  const [cls, label] = map[syncStatus.state] || map.idle;
  el.className = `syncdot ${cls}`;
  el.textContent = DB.S.outboxCount && syncStatus.state !== 'syncing' ? `${label} · ${DB.S.outboxCount}` : label;
}

async function boot() {
  $('#back').onclick = () => history.back();
  $('#syncdot').onclick = () => go('#/sync');
  syncStatus.listeners.add(() => { syncDot(); });
  DB.onChange((kind) => { syncDot(); if (kind === 'remote' && !document.querySelector('form#f') && !document.querySelector('.rxitem')) render(); });
  ['pointerdown', 'keydown', 'touchstart'].forEach((ev) => document.addEventListener(ev, () => { lastActivity = Date.now(); }, { passive: true }));
  setInterval(() => { if (DB.S.key && Date.now() - lastActivity > IDLE_LOCK_MS) lockApp(); }, 15000);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && DB.S.key && Date.now() - lastActivity > IDLE_LOCK_MS) lockApp();
  });
  if ('serviceWorker' in navigator && location.protocol !== 'file:') navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  if (await DB.isPaired()) lockScreen(); else welcomeScreen();
}
boot();
