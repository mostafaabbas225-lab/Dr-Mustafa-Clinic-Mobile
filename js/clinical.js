// Clinical calculations — exact port of clinical_calc.py (desktop). Keep the two in step.
// Dates are handled as 'YYYY-MM-DD' strings and whole days (no time zones involved).

export const DAYS_TO_TERM = 280;
export const MAX_GA_DAYS = 308;

export function dayNum(iso) {
  if (!iso) return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso));
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
}
export function isoFromDay(n) {
  if (n === null || n === undefined) return null;
  return new Date(n * 86400000).toISOString().slice(0, 10);
}
export function todayIso() {
  const d = new Date();
  const p = (x) => String(x).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
export function todayNum() { return dayNum(todayIso()); }
export function addDays(iso, n) { const d = dayNum(iso); return d === null ? null : isoFromDay(d + n); }

export function ageYears(dob, on) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(dob || ''));
  if (!m) return null;
  const t = /^(\d{4})-(\d{2})-(\d{2})/.exec(on || todayIso());
  let y = +t[1] - +m[1];
  if (+t[2] < +m[2] || (+t[2] === +m[2] && +t[3] < +m[3])) y -= 1;
  return y >= 0 && y < 130 ? y : null;
}

export function gaText(days) {
  if (days === null || days === undefined || days < 0) return null;
  return `${Math.floor(days / 7)}w + ${days % 7}d`;
}

export function acogThreshold(usGaDays) {
  const w = usGaDays / 7;
  if (w < 9) return 5;
  if (w < 14) return 7;
  if (w < 16) return 7;
  if (w < 22) return 10;
  if (w < 28) return 14;
  return 21;
}

/** Returns {start (iso), method, note}. */
export function chooseDating(lmp, scanDate, scanGaDays) {
  let usStart = null;
  if (scanDate && scanGaDays) usStart = addDays(scanDate, -scanGaDays);
  if (!lmp && !usStart) return { start: null, method: null, note: 'No dating information.' };
  if (!usStart) return { start: lmp, method: 'LMP', note: 'Dated by LMP (no dating ultrasound recorded).' };
  if (!lmp) {
    let note = 'Dated by ultrasound (LMP unknown).';
    if (scanGaDays >= 22 * 7) note += ' Ultrasound after 22 weeks is a less accurate dating method — interpret with caution.';
    return { start: usStart, method: 'Ultrasound', note };
  }
  const lmpGaAtScan = dayNum(scanDate) - dayNum(lmp);
  const diff = Math.abs(lmpGaAtScan - scanGaDays);
  const limit = acogThreshold(scanGaDays);
  if (diff > limit) {
    let note = `LMP and ultrasound differ by ${diff} days (> ${limit} days allowed at ${gaText(scanGaDays)}): re-dated by ultrasound (ACOG CO 700).`;
    if (scanGaDays >= 22 * 7) note += ' Late ultrasound dating — consider suboptimally dated pregnancy.';
    return { start: usStart, method: 'Ultrasound (re-dated)', note };
  }
  return { start: lmp, method: 'LMP (confirmed by ultrasound)',
           note: `LMP and ultrasound differ by ${diff} days (≤ ${limit} days): LMP dating kept (ACOG CO 700).` };
}

export function pregnancyStart(method, lmp, scanDate, scanDays) {
  method = method || 'LMP';
  const hasScan = scanDate && scanDays !== null && scanDays !== undefined && scanDays !== '';
  if (method.startsWith('Ultrasound') && hasScan) return addDays(scanDate, -Number(scanDays));
  if (lmp) return String(lmp).slice(0, 10);
  if (hasScan) return addDays(scanDate, -Number(scanDays));
  return null;
}
export function pregStart(p) { return p ? pregnancyStart(p.dating_method, p.lmp, p.dating_scan_date, p.dating_scan_ga_days) : null; }

export function gaDaysOn(start, on) {
  if (!start) return null;
  return dayNum(on || todayIso()) - dayNum(start);
}

export function parseBp(text) {
  const m = /^\s*(\d{2,3})\s*\/\s*(\d{2,3})/.exec(String(text || ''));
  return m ? [parseInt(m[1], 10), parseInt(m[2], 10)] : [null, null];
}
export function bpCategory(s, d) {
  if (!s || !d) return null;
  if (s >= 160 || d >= 110) return 'severe';
  if (s >= 140 || d >= 90) return 'high';
  return null;
}

export const ROBSON_DESCRIPTIONS = {
  1: 'Nulliparous, singleton cephalic, ≥37 wk, spontaneous labour',
  2: 'Nulliparous, singleton cephalic, ≥37 wk, induced or CS before labour',
  3: 'Multiparous without previous CS, singleton cephalic, ≥37 wk, spontaneous labour',
  4: 'Multiparous without previous CS, singleton cephalic, ≥37 wk, induced or CS before labour',
  5: 'All multiparous with ≥1 previous CS, singleton cephalic, ≥37 wk',
  6: 'All nulliparous breech',
  7: 'All multiparous breech (including previous CS)',
  8: 'All multiple pregnancies (including previous CS)',
  9: 'All singleton transverse/oblique lie (including previous CS)',
  10: 'All singleton cephalic <37 wk (including previous CS)',
};
export const PREV_CS_OPTIONS = ['Unknown', 'No', 'Yes — one', 'Yes — two or more'];

function hasPrevCs(v) {
  if (v === 'No') return false;
  if (v === 'Yes' || v === 'Yes — one' || v === 'Yes — two or more') return true;
  return null;
}

/** Returns [group|null, subgroup|null, explanation]. */
export function calculateRobson(para, previousCs, multiple, presentation, gaWeeks, onset) {
  if (multiple === 'Multiple') return [8, '8', 'Multiple pregnancy — Group 8'];
  if (multiple !== 'Singleton') return [null, null, 'Unclassified: number of fetuses is missing or unknown.'];
  if (para === null || para === undefined || para === '' || Number(para) < 0)
    return [null, null, 'Unclassified: previous births (para) have not been entered.'];
  para = Number(para);
  if (presentation === 'Transverse / oblique') return [9, '9', 'Singleton transverse / oblique lie — Group 9'];
  if (presentation !== 'Cephalic' && presentation !== 'Breech')
    return [null, null, 'Unclassified: fetal presentation is missing or unknown.'];
  gaWeeks = Number(gaWeeks || 0);
  if (!gaWeeks || gaWeeks < 20 || gaWeeks > 44) return [null, null, 'Unclassified: enter a valid gestational age at admission.'];
  if (presentation === 'Breech') return para === 0 ? [6, '6', 'Nulliparous breech — Group 6'] : [7, '7', 'Multiparous breech — Group 7'];
  if (gaWeeks < 37) return [10, '10', 'Singleton cephalic preterm — Group 10'];
  const prev = hasPrevCs(previousCs);
  if (prev === null) return [null, null, 'Unclassified: previous caesarean history is missing.'];
  if (prev) {
    if (para === 0) return [null, null, 'Unclassified: previous caesarean with para 0 is inconsistent; verify history.'];
    const sub = { 'Yes — one': '5.1', 'Yes — two or more': '5.2' }[previousCs] || '5';
    return [5, sub, `Multiparous with previous caesarean — Group ${sub}`];
  }
  if (onset === 'Spontaneous labour')
    return para === 0 ? [1, '1', 'Nulliparous, term, singleton cephalic, spontaneous labour — Group 1']
                      : [3, '3', 'Multiparous, no previous CS, term, singleton cephalic, spontaneous labour — Group 3'];
  if (onset === 'Induced labour' || onset === 'Pre-labour caesarean') {
    const base = para === 0 ? 2 : 4;
    const sub = `${base}${onset === 'Induced labour' ? 'a' : 'b'}`;
    return [base, sub, `${base === 2 ? 'Nulliparous' : 'Multiparous, no previous CS'}, term, singleton cephalic, ` +
      `${sub.endsWith('a') ? 'induced labour' : 'caesarean before labour'} — Group ${sub}`];
  }
  return [null, null, 'Unclassified: labour onset is missing or unknown.'];
}

export function robsonWarnings(mode, onset, previousCs, obPrevCs, obPara, para) {
  const w = [];
  if (onset === 'Pre-labour caesarean' && mode !== 'Caesarean section')
    w.push("Onset is 'Pre-labour caesarean' but mode of birth is not caesarean section.");
  if (obPrevCs !== null && obPrevCs !== undefined && obPrevCs > 0 && previousCs === 'No')
    w.push(`Obstetric history records ${obPrevCs} previous CS, but 'No previous CS' was selected.`);
  if (obPrevCs === 0 && hasPrevCs(previousCs)) w.push('Previous CS selected, but obstetric history records 0 previous CS.');
  if (obPrevCs !== null && obPrevCs !== undefined && obPrevCs >= 2 && previousCs === 'Yes — one')
    w.push(`Obstetric history records ${obPrevCs} previous CS (subgroup 5.2 expected).`);
  if (obPara !== null && obPara !== undefined && para !== null && para !== undefined && para >= 0 && obPara !== para)
    w.push(`Para entered (${para}) differs from obstetric history (${obPara}).`);
  return w;
}

export function robsonReport(rows) {
  const total = rows.length;
  const csTotal = rows.filter(([, m]) => m === 'Caesarean section').length;
  const groups = [];
  for (let g = 1; g <= 10; g++) {
    const n = rows.filter(([gr]) => gr === g).length;
    const cs = rows.filter(([gr, m]) => gr === g && m === 'Caesarean section').length;
    groups.push({ group: g, description: ROBSON_DESCRIPTIONS[g], n,
      size_pct: total ? n / total * 100 : 0, cs, cs_rate: n ? cs / n * 100 : null,
      abs_contrib: total ? cs / total * 100 : 0, rel_contrib: csTotal ? cs / csTotal * 100 : 0 });
  }
  return { total, cs_total: csTotal, cs_rate: total ? csTotal / total * 100 : 0,
           unclassified: rows.filter(([gr]) => gr === null || gr === undefined).length, groups };
}

export function antenatalReminders(gaDays, rhNeg, previousCs, age, sbp, dbp) {
  const out = [];
  const cat = bpCategory(sbp, dbp);
  if (cat === 'severe') out.push(['danger', `BP ${sbp}/${dbp} — SEVERE range`]);
  else if (cat === 'high') out.push(['warn', `BP ${sbp}/${dbp} — ≥140/90`]);
  if (rhNeg) out.push(['warn', 'Rh negative — anti-D plan']);
  if (previousCs) out.push(['info', `Previous CS ×${previousCs} — VBAC counselling / placenta site`]);
  if (age !== null && age !== undefined && age >= 35) out.push(['info', `Age ${age}`]);
  if (gaDays !== null && gaDays !== undefined) {
    const w = gaDays / 7;
    if (w >= 11 && w < 16) out.push(['info', 'Aspirin risk assessment (11–16 wk)']);
    if (w >= 24 && w < 29) out.push(['info', 'OGTT window (24–28 wk)']);
    if (rhNeg && w >= 27 && w < 30) out.push(['warn', 'Routine anti-D window (28 wk)']);
    if (gaDays > 41 * 7) out.push(['warn', 'Beyond 41 wk — induction plan']);
  }
  return out;
}

export function isRhNegative(...values) {
  return values.some((v) => { const s = String(v || '').trim(); return s.endsWith('-') || s.includes('Negative'); });
}
