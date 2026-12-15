// Prescription suggestions and safety checks — exact port of prescribing.py (desktop).
import { addDays, todayIso } from './clinical.js';

const KW_NTD_RISK = ['epilep', 'صرع', 'diabet', 'سكر', 'neural tube', 'ntd', 'spina bifida', 'anenceph', 'أنبوب عصبي'];
const KW_PE_HIGH = ['pre-eclampsia', 'preeclampsia', 'pre eclampsia', 'eclampsia', 'تسمم', 'chronic hypertension',
  'hypertension', 'ضغط', 'diabet', 'سكر', 'kidney', 'renal', 'ckd', 'كلى', 'lupus', 'sle',
  'antiphospholipid', 'aps', 'مناعة', 'twin', 'توأم', 'triplet'];
const KW_PE_FAMILY = ['pre-eclampsia', 'preeclampsia', 'تسمم'];
const KW_ASTHMA = ['asthma', 'ربو', 'حساسية صدر'];
const NSAIDS = ['ibuprofen', 'mefenamic', 'diclofenac', 'naproxen', 'ketoprofen', 'aspirin', 'celecoxib'];
const ALLERGY_CLASSES = {
  penicillin: ['amoxicillin', 'ampicillin', 'augmentin', 'penicillin'],
  'بنسلين': ['amoxicillin', 'ampicillin', 'augmentin', 'penicillin'],
  cephalosporin: ['cefalexin', 'ceftriaxone', 'cefuroxime'],
  nsaid: NSAIDS, 'مسكنات': NSAIDS, aspirin: NSAIDS, 'أسبرين': NSAIDS, 'اسبرين': NSAIDS,
  metronidazole: ['metronidazole'], 'فلاجيل': ['metronidazole'], flagyl: ['metronidazole'],
  iron: ['iron', 'ferric', 'ferrous'], 'حديد': ['iron', 'ferric', 'ferrous'],
  sulfa: ['sulfamethoxazole', 'co-trimoxazole'],
  tetracycline: ['doxycycline', 'tetracycline'],
};
export const NO_ALLERGY_WORDS = new Set(['none', 'nil', 'no', 'nkda', '-', 'no known allergies', 'لا', 'لا يوجد', 'مفيش']);

const isAscii = (s) => /^[\x00-\x7F]*$/.test(s);
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function has(text, words) {
  const t = String(text || '').toLowerCase();
  const found = [];
  for (const w of words) {
    if (isAscii(w) && w.length <= 4) {
      if (new RegExp(`\\b${escRe(w)}\\b`).test(t)) found.push(w);
    } else if (t.includes(w)) found.push(w);
  }
  return found;
}

export function gaLabel(d) { return d === null || d === undefined ? '—' : `${Math.floor(d / 7)}w+${d % 7}d`; }

export function newContext() {
  return { ga_days: null, pregnancy_start: null, ongoing_pregnancy: false, age: null, para: null,
           rh_negative: false, last_sbp: null, last_dbp: null, allergies: '', history_text: '',
           family_text: '', days_since_delivery: null, today: todayIso() };
}

export function preeclampsiaRisk(ctx) {
  const high = [];
  const found = has(ctx.history_text, KW_PE_HIGH);
  if (found.length) high.push('history: ' + [...new Set(found)].sort().slice(0, 4).join(', '));
  if (ctx.last_sbp && ctx.last_dbp && (ctx.last_sbp >= 140 || ctx.last_dbp >= 90)) high.push(`BP ${ctx.last_sbp}/${ctx.last_dbp}`);
  const moderate = [];
  if (ctx.para === 0) moderate.push('first pregnancy (para 0)');
  if (ctx.age !== null && ctx.age !== undefined && ctx.age >= 40) moderate.push(`age ${ctx.age}`);
  if (has(ctx.family_text, KW_PE_FAMILY).length) moderate.push('family history of pre-eclampsia');
  return [high, moderate];
}

/** Returns [[template_key, reason], ...] */
export function suggest(templates, ctx) {
  const byRule = {};
  for (const t of templates) {
    if ((t.active === undefined || Number(t.active)) && t.rule && !(t.rule in byRule)) byRule[t.rule] = t.key;
  }
  const out = [];
  const add = (rule, reason) => { if (rule in byRule) out.push([byRule[rule], reason]); };
  const ga = ctx.ongoing_pregnancy ? ctx.ga_days : null;
  if (ga !== null && ga !== undefined) {
    const w = ga / 7;
    if (w < 12) {
      const ntd = has(ctx.history_text, KW_NTD_RISK);
      if (ntd.length) add('folic_high', `GA ${gaLabel(ga)} + NTD risk (${ntd.slice(0, 3).join(', ')}) → 5 mg`);
      else add('folic_routine', `GA ${gaLabel(ga)} (<12 wk)`);
    }
    if (w >= 16) {
      add('iron_routine', `GA ${gaLabel(ga)} (≥16 wk)`);
      add('calcium', `GA ${gaLabel(ga)} (≥16 wk)`);
    }
    if (w >= 11 && w < 36) {
      const [high, moderate] = preeclampsiaRisk(ctx);
      if (high.length || moderate.length >= 2) {
        const why = high.concat(moderate).join('; ');
        const late = w >= 16 ? ' — ideally started before 16 wk' : '';
        add('aspirin', `Pre-eclampsia risk: ${why}${late}`);
      }
    }
    if (ctx.last_sbp && ctx.last_dbp && (ctx.last_sbp >= 140 || ctx.last_dbp >= 90)) {
      if (has(ctx.history_text, KW_ASTHMA).length) add('bp_alt', `BP ${ctx.last_sbp}/${ctx.last_dbp} — asthma recorded, labetalol avoided`);
      else add('bp_first', `BP ${ctx.last_sbp}/${ctx.last_dbp} (≥140/90)`);
    }
    if (ctx.rh_negative && w >= 26 && w < 30) add('anti_d', `Rh negative, GA ${gaLabel(ga)} (28-week anti-D)`);
  }
  if (ctx.days_since_delivery !== null && ctx.days_since_delivery !== undefined && !ctx.ongoing_pregnancy) {
    if (ctx.days_since_delivery <= 7) add('postpartum_analgesia', `Delivered ${ctx.days_since_delivery} day(s) ago`);
    if (ctx.days_since_delivery <= 42) add('postpartum_contraception', `Postpartum day ${ctx.days_since_delivery}`);
  }
  const seen = new Set();
  return out.filter(([k]) => (seen.has(k) ? false : (seen.add(k), true)));
}

export function stopDateText(ctx, stopWeeks) {
  if (!stopWeeks || !ctx.pregnancy_start || !ctx.ongoing_pregnancy) return '';
  const d = addDays(ctx.pregnancy_start, 7 * Number(stopWeeks));
  if (d < ctx.today) return ` — (تجاوزت ${stopWeeks} أسبوع: راجع الإيقاف)`;
  return ` — يتوقف عند ${stopWeeks} أسبوع (${d})`;
}

function normIngredient(s) { return String(s || '').trim().toLowerCase().split(/[\s(/+]/)[0]; }

export function allergyHits(allergies, item) {
  const a = String(allergies || '').trim().toLowerCase();
  if (!a || NO_ALLERGY_WORDS.has(a)) return [];
  const target = `${item.active_ingredient || ''} ${item.brand || ''}`.toLowerCase();
  const hits = [];
  for (const tok of a.split(/[,\s;/،.]+/)) if (tok.length >= 4 && target.includes(tok)) hits.push(tok);
  for (const [cls, members] of Object.entries(ALLERGY_CLASSES)) {
    if (a.includes(cls) && members.some((m) => target.includes(m))) hits.push(cls);
  }
  return [...new Set(hits)].sort();
}

/** Returns [[level, message], ...] with level danger | warn | info. */
export function check(items, ctx) {
  const out = [];
  const ga = ctx.ongoing_pregnancy ? ctx.ga_days : null;
  const seen = {};
  const asthma = has(ctx.history_text, KW_ASTHMA).length > 0;
  for (const it of items) {
    const name = it.brand || it.active_ingredient || '?';
    const ing = String(it.active_ingredient || '').toLowerCase();
    const hits = allergyHits(ctx.allergies, it);
    if (hits.length) out.push(['danger', `${name}: matches recorded allergy (${hits.join(', ')})`]);
    else if (ing.includes('cef') && ['penicillin', 'بنسلين'].some((w) => String(ctx.allergies || '').toLowerCase().includes(w)))
      out.push(['warn', `${name}: penicillin allergy recorded — low cross-reactivity; avoid if anaphylaxis`]);
    if (ctx.ongoing_pregnancy && Number(it.avoid_in_pregnancy)) out.push(['danger', `${name}: not for use in an ongoing pregnancy`]);
    const key = normIngredient(ing);
    if (key) {
      if (key in seen && seen[key] !== name) out.push(['warn', `Duplicate active ingredient: ${seen[key]} and ${name}`]);
      if (!(key in seen)) seen[key] = name;
    }
    if (ing.includes('labetalol') && asthma) out.push(['danger', `${name}: labetalol with asthma recorded in history`]);
    if (ga !== null && ga !== undefined) {
      if (['ibuprofen', 'mefenamic', 'diclofenac', 'naproxen'].some((n) => ing.includes(n)))
        out.push([ga >= 140 ? 'danger' : 'warn', `${name}: NSAID in pregnancy (GA ${gaLabel(ga)})`]);
      if (ing.includes('nitrofurantoin') && ga >= 252) out.push(['warn', `${name}: avoid near term (GA ${gaLabel(ga)})`]);
      if (ing.includes('(iv)') && ga < 98) out.push(['danger', `${name}: IV iron is for 2nd/3rd trimester only (GA ${gaLabel(ga)})`]);
      if (ing.includes('aspirin') && ga >= 252) out.push(['warn', `${name}: aspirin is usually stopped at 36 weeks`]);
      if (ing.includes('ondansetron') && ga < 84) out.push(['info', `${name}: first-trimester use — discuss small oral-cleft signal`]);
      if (ing.includes('fluconazole')) out.push(['danger', `${name}: oral fluconazole in pregnancy — use vaginal clotrimazole`]);
      if (ing.includes('doxycycline')) out.push(['danger', `${name}: doxycycline in pregnancy — consider azithromycin`]);
    }
  }
  return out;
}

function roundHalfEven(x) {
  const f = Math.floor(x), d = x - f;
  if (Math.abs(d - 0.5) < 1e-9) return f % 2 === 0 ? f : f + 1;
  return Math.round(x);
}

export function ganzoni(weight, hb, target = 11.0, stores = 500) {
  if (weight <= 0 || hb <= 0 || target <= hb) return 0;
  return roundHalfEven(weight * (target - hb) * 2.4 + stores);
}

export function ivIronPlan(product, weight, total) {
  if (total <= 0) return '';
  const perSession = Math.floor(Math.min(1000, 20 * weight));
  const p = String(product).toLowerCase();
  if (p.includes('dextran') || p.includes('cosmofer')) {
    const cap = Math.floor(20 * weight);
    if (total <= cap) return `الجرعة الكلية المحسوبة ${total} مجم (${(total / 50).toFixed(1)} مل) — جلسة واحدة`;
    const n = Math.ceil(total / cap);
    return `الجرعة الكلية المحسوبة ${total} مجم — على ${n} جلسات (بحد أقصى ${cap} مجم/جلسة)`;
  }
  const n = Math.ceil(total / perSession);
  if (n === 1) return `الجرعة الكلية المحسوبة ${total} مجم (${(total / 50).toFixed(1)} مل) — جلسة واحدة`;
  const last = total - perSession * (n - 1);
  return `الجرعة الكلية المحسوبة ${total} مجم — ${n} جلسات بفاصل أسبوع: ${perSession} مجم × ${n - 1} ثم ${last} مجم`;
}
