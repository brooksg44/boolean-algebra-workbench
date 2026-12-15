'use strict';

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

const state = {
  notation: localStorage.getItem('notation') || 'tb',
  data: null,          // last analysis result
  kmapOverlay: 'sop',
  qmKind: 'sop',
  circuitKind: 'sop',
  hlGroup: null,
  fi: 0,               // selected function index
  multiKind: 'sop',
  kmapAll: false,
  ldSrc: 'sop',         // ladder source: sop | pos | joint      // K-Map tab: all outputs side by side
};

const COLORS = ['#e03131', '#2f9e44', '#1971c2', '#f08c00', '#9c36b5', '#0c8599', '#d6336c', '#5c940d',
  '#4263eb', '#e8590c', '#7048e8', '#087f5b'];

const EXAMPLES = [
  ['Consensus theorem', "AB + A'C + BC"],
  ['Distributive POS', "(A + B)(A' + C)"],
  ['3-input parity', 'A ⊕ B ⊕ C'],
  ['Majority (carry out)', 'AB + BC + AC'],
  ['Full-adder sum', "A XOR B XOR C"],
  ['De Morgan', "(AB)' + (A + B)'"],
  ['Chain of implications', '(A → B)(B → C)(C → D)'],
  ['2:1 multiplexer', "S'I0 + S I1"],
  ['4-variable textbook', "A'B'C' + A'B'C + A'BC'D + AB'C' + ABC'D' + A'BC D'"],
  ['Absorption', "A + AB + A(B + C)'"],
  ['If-then-else', 'ITE(A, B XNOR C, D)'],
  ['Tautology', "A + A' (B + C)' + B + C"],
  ['Full adder (2 outputs)', 'S = A ⊕ B ⊕ C\nCout = AB + C(A ⊕ B)'],
  ['Shared terms (2 outputs)', "F = A'B + BC\nG = AB' + AC"],
  ['Half adder + borrow (3 outputs)', "S = A XOR B\nC = AB\nBorrow = A'B"],
  ['Comparator A1A0 > B1B0', "A1 B1' + A0 B1' B0' + A1 A0 B0'"],
];

// ---------------------------------------------------------------- helpers

function notation() { return state.notation; }

function shortNames(vars) { return vars.every(v => /^[A-Za-z]\d*$/.test(v)); }

function texName(n) { return n.replace(/^([A-Za-z]+)_?(\d+)$/, '$1_{$2}'); }

function mathHTML(tex) {
  if (window.katex) {
    try { return katex.renderToString(tex, { throwOnError: false }); } catch (e) { /* fall through */ }
  }
  return esc(tex);
}

// render an expression object {tb, op, tex, py}
function exprHTML(e) {
  if (!e) return '';
  const n = notation();
  if (n === 'math') return mathHTML(e.tex);
  return esc(e[n] || e.tb);
}
function exprText(e) {
  const n = notation();
  return n === 'math' ? e.tex : (e[n] || e.tb);
}

// a single cube as a product (sop) or a sum (pos) term
function cubeTerm(cube, vars, kind) {
  const n = notation();
  const lits = [];
  [...cube].forEach((c, i) => {
    if (c === '-') return;
    const neg = kind === 'sop' ? c === '0' : c === '1';
    const v = vars[i];
    if (n === 'math') lits.push(neg ? `\\overline{${texName(v)}}` : texName(v));
    else if (n === 'op' || n === 'py') lits.push(neg ? '~' + v : v);
    else lits.push(neg ? v + "'" : v);
  });
  if (!lits.length) return kind === 'sop' ? '1' : '0';
  const jux = shortNames(vars);
  let s;
  if (kind === 'sop') {
    if (n === 'math') s = lits.join(jux ? ' ' : ' \\cdot ');
    else if (n === 'op') s = lits.join(' & ');
    else if (n === 'py') s = lits.length > 1 ? `And(${lits.join(', ')})` : lits[0];
    else s = lits.join(jux ? '' : '·');
  } else {
    if (n === 'op') s = lits.join(' | ');
    else if (n === 'py') s = lits.length > 1 ? `Or(${lits.join(', ')})` : lits[0];
    else s = lits.join(' + ');
    if (lits.length > 1 && n !== 'py') s = n === 'math' ? `\\left(${s}\\right)` : `(${s})`;
  }
  return s;
}
function cubeHTML(cube, vars, kind) {
  const s = cubeTerm(cube, vars, kind);
  return notation() === 'math' ? mathHTML(s) : esc(s);
}

function bits(i, n) { return n ? i.toString(2).padStart(n, '0') : ''; }

function cubeContains(cube, i) {
  const n = cube.length;
  for (let k = 0; k < n; k++) {
    const c = cube[k];
    if (c === '-') continue;
    if (((i >> (n - 1 - k)) & 1) !== +c) return false;
  }
  return true;
}

function listStr(a) { return a.length ? a.join(', ') : '—'; }

function exprBox(label, e, meta = '') {
  if (!e) return '';
  const isMath = notation() === 'math';
  return `<div class="exprbox"><div class="lab">${label}</div>
    <div class="val ${isMath ? 'math' : ''}">${exprHTML(e)}${meta ? `<div class="meta">${meta}</div>` : ''}</div>
    <button class="copy" title="Copy" data-copy="${esc(exprText(e))}">⧉</button></div>`;
}

function badge(label, yes) { return `<span class="badge ${yes ? 'yes' : 'no'}">${yes ? '✓' : '✗'} ${esc(label)}</span>`; }

// ---------------------------------------------------------------- API

async function api(path, body) {
  $('#busy').hidden = false;
  try {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const j = await r.json();
    if (!j.ok) throw new Error(j.error);
    return j.result;
  } finally { $('#busy').hidden = true; }
}

function showError(msg) {
  const el = $('#error');
  el.hidden = !msg;
  el.textContent = msg || '';
}

async function analyze(body, keepFi = false) {
  showError('');
  try {
    const d = await api('/api/analyze', body);
    state.data = d;
    if (!keepFi || state.fi >= d.functions.length) state.fi = 0;
    renderAll();
  } catch (e) { showError(e.message); }
}

// the currently selected function, with the shared variable info attached
function cur() {
  const D = state.data;
  return Object.assign({ vars: D.vars, n: D.n }, D.functions[state.fi]);
}

function editOutput(i, fi = state.fi) {
  const D = state.data;
  if (!D || D.too_many) return;
  const next = { '0': '1', '1': '-', '-': '0' };
  const functions = D.functions.map((f, k) => {
    const outputs = f.outputs.slice();
    if (k === fi) outputs[i] = next[outputs[i]];
    return { name: f.name, outputs };
  });
  state.fi = fi;
  analyze({ mode: 'table', vars: D.vars.join(','), functions }, true);
}

// ---------------------------------------------------------------- rendering

function renderAll() {
  const D = state.data;
  if (!D) return;
  $('#results').hidden = false;
  renderFnBar(D);
  const d = cur();
  renderHead(d);
  const tabs = ['summary', 'tt', 'kmap', 'qm', 'forms', 'props', 'vars', 'circuit', 'ld', 'bdd', 'multi'];
  const multiBtn = $('#result-tabs [data-tab="multi"]');
  if (D.too_many) {
    $('#p-summary').innerHTML = `<p class="warn">This expression has ${d.n} variables. Truth tables, K-maps and exact minimization
      are limited to 8 variables; showing Espresso minimization and expression transforms.</p>` +
      exprBox('Espresso SOP', d.espresso_sop);
    renderForms(d);
    for (const t of tabs) $(`#result-tabs [data-tab="${t}"]`).hidden = !['summary', 'forms'].includes(t);
    ensureVisibleTab();
    return;
  }
  for (const t of tabs) $(`#result-tabs [data-tab="${t}"]`).hidden = false;
  $('#result-tabs [data-tab="forms"]').hidden = !d.expression;
  multiBtn.hidden = !D.multi;
  ensureVisibleTab();
  renderSummary(d); renderTT(d); renderKmap(d); renderQM(d); renderForms(d);
  renderProps(d); renderVars(d); renderCircuit(d); renderLD(D); renderBDD(d); renderMulti(D);
}

function ensureVisibleTab() {
  const active = $('#result-tabs button.active');
  if (active && active.hidden) $('#result-tabs [data-tab="summary"]').click();
}

function renderFnBar(D) {
  const bar = $('#fn-bar');
  if (D.functions.length < 2) { bar.hidden = true; return; }
  bar.hidden = false;
  bar.innerHTML = 'Function: ' + D.functions.map((f, i) =>
    `<button class="ghost ${i === state.fi ? 'on' : ''}" data-fi="${i}">${esc(f.name)}</button>`).join(' ') +
    ` <span class="muted">· ${D.functions.length} outputs over ${D.vars.map(esc).join(', ')} · see the Multi-output tab for shared terms</span>`;
  $$('[data-fi]', bar).forEach(b => b.onclick = () => { state.fi = +b.dataset.fi; renderAll(); });
}

function fname(d) { return `${d.name}(${d.vars.join(', ')})`; }

function renderHead(d) {
  if (d.too_many) { $('#fn-head').innerHTML = exprBox(esc(d.name), d.expression.original); return; }
  const m = `Σm(${d.minterms.join(', ')})` + (d.dontcares.length ? ` + d(${d.dontcares.join(', ')})` : '');
  const M = `ΠM(${d.maxterms.join(', ')})` + (d.dontcares.length ? ` · D(${d.dontcares.join(', ')})` : '');
  let h = '';
  if (d.expression) h += `<div><span class="lbl">${esc(fname(d))} =</span> ${exprHTML(d.expression.original)}</div>`;
  h += `<div><span class="lbl">${esc(fname(d))} =</span> ${esc(m)}</div>`;
  h += `<div><span class="lbl">${esc(fname(d))} =</span> ${esc(M)}</div>`;
  $('#fn-head').innerHTML = h;
}

function costMeta(c) {
  return `${c.terms} term${c.terms === 1 ? '' : 's'} · ${c.literals} literals · ${c.gates} gates · ${c.gate_inputs} gate inputs · ${c.inverters} inverters`;
}

function renderSummary(d) {
  const mn = d.minimal;
  let h = '<div class="grid2"><div>';
  h += '<h3>Minimized (exact: Quine–McCluskey + Petrick)</h3>';
  h += exprBox('Minimal SOP', mn.sop.expr, costMeta(mn.sop.cost));
  mn.sop.alternatives.forEach((a, i) => { h += exprBox(`  alternative ${i + 2}`, a.expr, 'equal cost'); });
  h += exprBox('Minimal POS', mn.pos.expr, costMeta(mn.pos.cost));
  mn.pos.alternatives.forEach((a, i) => { h += exprBox(`  alternative ${i + 2}`, a.expr, 'equal cost'); });
  if (!mn.exact) h += '<p class="warn">The exact search hit its time limit; the best cover found is shown.</p>';
  h += '<h3>Espresso (PyEDA heuristic minimizer)</h3>';
  h += exprBox('Espresso SOP', d.espresso.sop.expr, `${d.espresso.sop.cubes.length} terms`);
  h += exprBox('Espresso POS', d.espresso.pos.expr, `${d.espresso.pos.cubes.length} terms`);
  h += '<h3>Universal-gate forms</h3>';
  h += exprBox('NAND–NAND', mn.nand, 'from minimal SOP');
  h += exprBox('NOR–NOR', mn.nor, 'from minimal POS');
  h += '</div><div>';
  h += '<h3>Canonical forms</h3>';
  const m = d.minterms, M = d.maxterms;
  h += exprBox('Canonical SOP<br><small>sum of minterms</small>', d.canonical.sop,
    `Σm(${listStr(m)}) · ${m.length} minterm${m.length === 1 ? '' : 's'}`);
  h += exprBox('Canonical POS<br><small>product of maxterms</small>', d.canonical.pos,
    `ΠM(${listStr(M)}) · ${M.length} maxterm${M.length === 1 ? '' : 's'}`);
  if (d.dontcares.length) h += `<p class="warn">Don't cares d(${d.dontcares.join(', ')}) are left out of the canonical forms and used freely by the minimizers.</p>`;
  h += '<h3>Related functions</h3>';
  h += exprBox(`Complement ${esc(d.name)}'`, d.derived.complement);
  h += exprBox(`Dual ${esc(d.name)}<sup>D</sup>`, d.derived.dual, 'swap AND↔OR and 0↔1');
  h += exprBox('Reed–Muller / ANF', d.derived.anf, `algebraic normal form (XOR of ANDs), degree ${d.derived.anf_degree}`);
  if (d.dontcares.length) h += '<p class="muted" style="font-size:13px">Related functions use don\'t cares as resolved by the minimal SOP.</p>';
  h += '</div></div>';
  $('#p-summary').innerHTML = h;
}

function renderTT(d) {
  const D = state.data, n = d.n, vars = d.vars, F = D.functions;
  let h = `<p class="hint">Click any output to cycle 0 → 1 → X. ${d.outputs.length} rows${F.length > 1 ? `, ${F.length} outputs (selected: <b>${esc(d.name)}</b>)` : ''}.</p>
    <div class="tt-wrap"><table class="data"><thead><tr><th>#</th>`;
  h += vars.map(v => `<th>${esc(v)}</th>`).join('') +
    F.map((f, k) => `<th class="${k === state.fi && F.length > 1 ? 'selcol' : ''}">${esc(f.name)}</th>`).join('') +
    `<th>Minterm</th><th>Maxterm</th></tr></thead><tbody>`;
  for (let i = 0; i < d.outputs.length; i++) {
    const b = bits(i, n);
    const sep = n > 2 && i && i % (1 << Math.min(n - 1, 2)) === 0 ? ' class="sep"' : '';
    h += `<tr${sep}><td class="muted">${i}</td>` + [...b].map(c => `<td>${c}</td>`).join('');
    F.forEach((f, k) => {
      const o = f.outputs[i];
      const cls = o === '1' ? 'v1' : o === '0' ? 'v0' : 'vx';
      h += `<td class="out ${cls} ${k === state.fi && F.length > 1 ? 'selcol' : ''}" data-i="${i}" data-f="${k}">${o === '-' ? 'X' : o}</td>`;
    });
    h += `<td class="left"><span class="muted">m${i} = </span>${cubeHTML(b, vars, 'sop')}</td>` +
      `<td class="left"><span class="muted">M${i} = </span>${cubeHTML(b, vars, 'pos')}</td></tr>`;
  }
  h += '</tbody></table></div>';
  const el = $('#p-tt');
  el.innerHTML = h;
  $$('.out', el).forEach(td => td.onclick = () => editOutput(+td.dataset.i, +td.dataset.f));
}

// ---------------------------------------------------------------- K-map

const GRAY = { 0: [0], 1: [0, 1], 2: [0, 1, 3, 2] };

function kmapLayout(n) {
  if (n === 1) return { mapVars: [], rowVars: [], colVars: [0] };
  if (n === 2) return { mapVars: [], rowVars: [0], colVars: [1] };
  if (n === 3) return { mapVars: [], rowVars: [0], colVars: [1, 2] };
  if (n === 4) return { mapVars: [], rowVars: [0, 1], colVars: [2, 3] };
  if (n === 5) return { mapVars: [0], rowVars: [1, 2], colVars: [3, 4] };
  return { mapVars: [0, 1], rowVars: [2, 3], colVars: [4, 5] };
}

function kmapGroups(d) {
  const o = state.kmapOverlay;
  if (o === 'sop') return d.minimal.sop.cubes.map(c => ({ cube: c, kind: 'sop' }));
  if (o === 'pos') return d.minimal.pos.cubes.map(c => ({ cube: c, kind: 'pos' }));
  if (o === 'pi') return d.qm.sop.primes.map(p => ({ cube: p.cube, kind: 'sop' }));
  if (o === 'pi0') return d.qm.pos.primes.map(p => ({ cube: p.cube, kind: 'pos' }));
  return [];
}

const KMAP_HINT = n => '<p class="hint">Click a cell to cycle its value. Rows and columns use Gray-code order, so adjacent cells differ in one variable; groups open at an edge wrap around to the other side.' +
  (n >= 5 ? ' For 5–6 variables, cells in the same position on neighbouring maps are also adjacent.' : '') + '</p>';

function legendHTML(groups, vars) {
  return '<div class="legend">' + groups.map((g, gi) => {
    const id = g.id ?? gi;
    const who = g.used_by ? ` <small class="muted">${g.used_by.map(esc).join(',')}</small>` : '';
    return `<span data-g="${id}" style="border-color:${COLORS[id % COLORS.length]}">${cubeHTML(g.cube, vars, g.kind)}${who}</span>`;
  }).join('') + '</div>';
}

// one function's maps (1, 2 or 4 sub-maps); returns HTML
function kmapBlock(d, groups, fi) {
  const L = kmapLayout(d.n);
  const mapCodes = L.mapVars.length ? GRAY[L.mapVars.length] : [0];
  return mapCodes.map(mc => kmapSVG(d, L, mc, groups, fi)).join('');
}

// groups for function k under a given overlay; joint overlays use shared ids
function overlayGroups(D, k, ov) {
  const d = Object.assign({ vars: D.vars, n: D.n }, D.functions[k]);
  if (ov === 'jsop' || ov === 'jpos') {
    const M = D.multi[ov === 'jsop' ? 'sop' : 'pos'];
    const kind = ov === 'jsop' ? 'sop' : 'pos';
    return M.terms.map((t, id) => ({ cube: t.cube, kind, id, used_by: t.used_by }))
      .filter(g => g.used_by.includes(d.name));
  }
  const save = state.kmapOverlay;
  state.kmapOverlay = ov;
  const g = kmapGroups(d);
  state.kmapOverlay = save;
  return g;
}

// all outputs side by side
function kmapsAllHTML(D, ov) {
  const joint = ov === 'jsop' || ov === 'jpos';
  let h = '';
  if (joint) {
    const M = D.multi[ov === 'jsop' ? 'sop' : 'pos'];
    h += legendHTML(M.terms.map((t, id) => ({ cube: t.cube, kind: ov === 'jsop' ? 'sop' : 'pos', id, used_by: t.used_by })), D.vars);
  }
  h += '<div class="kmap-row">';
  D.functions.forEach((f, k) => {
    const d = Object.assign({ vars: D.vars, n: D.n }, f);
    const groups = overlayGroups(D, k, ov);
    h += `<div class="kmap-fn"><div class="kmap-title">${esc(f.name)}</div>`;
    if (!joint) h += legendHTML(groups, D.vars);
    else {
      const fx = D.multi[ov === 'jsop' ? 'sop' : 'pos'].functions[k];
      h += `<div class="kmap-expr">${esc(f.name)} = ${exprHTML(fx.expr)}</div>`;
    }
    h += `<div class="kmaps">${kmapBlock(d, groups, k)}</div></div>`;
  });
  return h + '</div>';
}

function bindKmapEvents(el) {
  $$('.kmap-cell', el).forEach(c => c.onclick = () => editOutput(+c.dataset.i, +c.dataset.f));
  $$('.legend span', el).forEach(s => {
    // a legend inside a function block highlights that block only; a global one, every map
    const scope = s.closest('.kmap-fn') || el;
    s.onmouseenter = () => highlightGroup(scope, +s.dataset.g, true);
    s.onmouseleave = () => highlightGroup(scope, +s.dataset.g, false);
  });
}

function renderKmap(d) {
  const el = $('#p-kmap');
  const D = state.data, n = d.n;
  if (n > 6) { el.innerHTML = '<p class="warn">K-maps are drawn for up to 6 variables. Use the Truth Table and Quine–McCluskey tabs.</p>'; return; }
  const multi = D.functions.length > 1;
  const all = multi && state.kmapAll;
  let ov = state.kmapOverlay;
  if (!all && (ov === 'jsop' || ov === 'jpos')) ov = state.kmapOverlay = ov === 'jsop' ? 'sop' : 'pos';
  const opt = (v, t) => `<button class="ghost ${ov === v ? 'on' : ''}" data-ov="${v}">${t}</button>`;
  let h = '';
  if (multi) {
    const vopt = (v, t) => `<button class="ghost ${state.kmapAll === v ? 'on' : ''}" data-all="${v}">${t}</button>`;
    h += `<div class="row">Show: ${vopt(false, `Selected function (${esc(d.name)})`)} ${vopt(true, `All ${D.functions.length} outputs side by side`)}</div>`;
  }
  h += `<div class="row">Groups: ${all ? opt('jsop', 'Joint SOP (shared terms)') + ' ' + opt('jpos', 'Joint POS (shared terms)') + ' ' : ''}${opt('sop', 'Minimal SOP (1s)')} ${opt('pos', 'Minimal POS (0s)')}
    ${opt('pi', 'All prime implicants')} ${opt('pi0', 'All prime implicates')} ${opt('none', 'None')}</div>`;
  if (all) {
    if (ov === 'jsop' || ov === 'jpos') h += '<p class="hint">Joint minimization: a term has the same color on every map it appears in. Hover a term in the legend to highlight it everywhere.</p>';
    h += kmapsAllHTML(D, ov);
  } else {
    const groups = kmapGroups(d);
    h += legendHTML(groups, d.vars) + `<div class="kmaps">${kmapBlock(d, groups, state.fi)}</div>`;
  }
  h += KMAP_HINT(n);
  el.innerHTML = h;
  $$('[data-ov]', el).forEach(b => b.onclick = () => { state.kmapOverlay = b.dataset.ov; renderKmap(d); });
  $$('[data-all]', el).forEach(b => b.onclick = () => {
    state.kmapAll = b.dataset.all === 'true';
    if (state.kmapAll && ['sop', 'pos'].includes(state.kmapOverlay)) state.kmapOverlay = 'j' + state.kmapOverlay;
    renderKmap(d);
  });
  bindKmapEvents(el);
}

function highlightGroup(el, gi, on) {
  $$(`.grp`, el).forEach(p => { p.style.opacity = on ? (p.dataset.g == gi ? 1 : 0.12) : 1; });
  $$(`.cellfill-${gi}`, el).forEach(r => { r.style.opacity = on ? 0.35 : 0; });
}

function kmapSVG(d, L, mapCode, groups, fi = state.fi) {
  const n = d.n, vars = d.vars;
  const rc = L.rowVars.length ? GRAY[L.rowVars.length] : [0];
  const cc = GRAY[L.colVars.length];
  const R = rc.length, C = cc.length;
  const cs = 58, ox = 70, oy = 64;
  const W = ox + C * cs + 14, H = oy + R * cs + 14;
  const idxOf = (r, c) => {
    let i = 0;
    const set = (vlist, code) => vlist.forEach((v, k) => { if ((code >> (vlist.length - 1 - k)) & 1) i |= 1 << (n - 1 - v); });
    set(L.mapVars, mapCode); set(L.rowVars, rc[r]); set(L.colVars, cc[c]);
    return i;
  };
  const rowName = L.rowVars.map(v => vars[v]).join('');
  const colName = L.colVars.map(v => vars[v]).join('');
  let s = `<svg width="${W}" height="${H + (L.mapVars.length ? 24 : 0)}" viewBox="0 ${L.mapVars.length ? -24 : 0} ${W} ${H + (L.mapVars.length ? 24 : 0)}">`;
  if (L.mapVars.length) {
    const t = L.mapVars.map((v, k) => `${vars[v]}=${(mapCode >> (L.mapVars.length - 1 - k)) & 1}`).join(', ');
    s += `<text x="${ox + C * cs / 2}" y="-6" text-anchor="middle" font-weight="700" fill="currentColor">${esc(t)}</text>`;
  }
  // corner label
  s += `<line x1="${ox - 48}" y1="${oy - 48}" x2="${ox}" y2="${oy}" stroke="var(--muted)"/>`;
  s += `<text x="${ox - 6}" y="${oy - 34}" text-anchor="end" font-size="13" fill="var(--accent)" font-weight="700">${esc(colName)}</text>`;
  s += `<text x="${ox - 44}" y="${oy - 6}" font-size="13" fill="var(--accent)" font-weight="700">${esc(rowName)}</text>`;
  cc.forEach((code, c) => {
    s += `<text x="${ox + c * cs + cs / 2}" y="${oy - 10}" text-anchor="middle" font-size="13" fill="var(--muted)">${bits(code, L.colVars.length)}</text>`;
  });
  rc.forEach((code, r) => {
    s += `<text x="${ox - 10}" y="${oy + r * cs + cs / 2 + 5}" text-anchor="end" font-size="13" fill="var(--muted)">${L.rowVars.length ? bits(code, L.rowVars.length) : ''}</text>`;
  });
  // cells
  for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
    const i = idxOf(r, c), o = d.outputs[i];
    const x = ox + c * cs, y = oy + r * cs;
    const col = o === '1' ? 'var(--one)' : o === '0' ? 'var(--zero)' : 'var(--dc)';
    s += `<g class="kmap-cell" data-i="${i}" data-f="${fi}"><rect x="${x}" y="${y}" width="${cs}" height="${cs}" fill="var(--cell)" stroke="var(--line)"/>`;
    groups.forEach((g, gi) => {
      const id = g.id ?? gi;
      if (cubeContains(g.cube, i)) s += `<rect class="cellfill-${id}" x="${x}" y="${y}" width="${cs}" height="${cs}" fill="${COLORS[id % COLORS.length]}" opacity="0" pointer-events="none"/>`;
    });
    s += `<text x="${x + cs / 2}" y="${y + cs / 2 + 7}" text-anchor="middle" font-size="20" font-weight="700" fill="${col}">${o === '-' ? 'X' : o}</text>`;
    s += `<text x="${x + 4}" y="${y + 12}" font-size="9.5" fill="var(--muted)">${i}</text></g>`;
  }
  // group outlines
  groups.forEach((g, gi) => {
    const inG = (r, c) => cubeContains(g.cube, idxOf(r, c));
    const id = g.id ?? gi;
    const color = COLORS[id % COLORS.length];
    const inset = 4 + (gi % 6) * 3;
    let path = '';
    for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
      if (!inG(r, c)) continue;
      // decide for each side: 'draw' | 'join' (neighbour in group) | 'open' (wraps)
      const side = (dr, dc) => {
        const nr = r + dr, nc = c + dc;
        if (nr >= 0 && nr < R && nc >= 0 && nc < C) return inG(nr, nc) ? 'join' : 'draw';
        const wr = (nr + R) % R, wc = (nc + C) % C;
        if ((R > 1 || dr === 0) && (C > 1 || dc === 0) && !(wr === r && wc === c) && inG(wr, wc)) return 'open';
        return 'draw';
      };
      const t = side(-1, 0), b = side(1, 0), l = side(0, -1), rt = side(0, 1);
      const x0 = ox + c * cs, y0 = oy + r * cs, x1 = x0 + cs, y1 = y0 + cs;
      const L0 = l === 'draw' ? x0 + inset : x0, R0 = rt === 'draw' ? x1 - inset : x1;
      const T0 = t === 'draw' ? y0 + inset : y0, B0 = b === 'draw' ? y1 - inset : y1;
      if (t === 'draw') path += `M${L0},${y0 + inset}H${R0}`;
      if (b === 'draw') path += `M${L0},${y1 - inset}H${R0}`;
      if (l === 'draw') path += `M${x0 + inset},${T0}V${B0}`;
      if (rt === 'draw') path += `M${x1 - inset},${T0}V${B0}`;
    }
    if (path) s += `<path class="grp" data-g="${id}" d="${path}" stroke="${color}" stroke-width="2.6" fill="none" stroke-linecap="round" pointer-events="none"/>`;
  });
  return s + '</svg>';
}

// ---------------------------------------------------------------- Quine–McCluskey

function renderQM(d) {
  const kind = state.qmKind;
  const q = d.qm[kind];
  const vars = d.vars;
  const dcs = new Set(d.dontcares);
  const mt = m => dcs.has(m) ? `<span class="vx">${m}</span>` : m;
  const opt = (v, t) => `<button class="ghost ${kind === v ? 'on' : ''}" data-k="${v}">${t}</button>`;
  let h = `<div class="row">Minimize: ${opt('sop', 'SOP: group the 1s (minterms)')} ${opt('pos', 'POS: group the 0s (maxterms)')}</div>`;
  const what = kind === 'sop' ? 'minterms' : 'maxterms';
  h += `<p class="hint">${kind === 'sop' ? 'Implicants' : 'Implicates (covering the 0s)'}: ${what} plus don't cares (<span class="vx">orange</span>). Terms that combine get a ✓; those left unchecked are prime.</p>`;
  if (!q.chart_minterms.length) {
    h += `<p>No ${what} to cover: the minimal ${kind.toUpperCase()} is the constant ${kind === 'sop' ? '0' : '1'}.</p>`;
    $('#p-qm').innerHTML = h; bindQM(d); return;
  }
  // Step 1: combining columns
  h += '<h3>Step 1 · Combine terms that differ in one bit</h3><div class="qm-cols">';
  q.columns.forEach((col, ci) => {
    h += `<div><table class="data"><thead><tr><th colspan="4">Column ${ci + 1}${ci ? ` (size-${1 << ci} groups)` : ''}</th></tr>
      <tr><th>#1s</th><th>${what}</th><th>${vars.map(esc).join('')}</th><th></th></tr></thead><tbody>`;
    col.forEach(g => g.items.forEach((it, k) => {
      h += `<tr${k === 0 ? ' class="sep"' : ''}><td class="muted">${k === 0 ? g.ones : ''}</td><td class="left">${it.minterms.map(mt).join(',')}</td>
        <td>${it.cube}</td><td>${it.used ? '<span class="chk">✓</span>' : '<b>PI</b>'}</td></tr>`;
    }));
    h += '</tbody></table></div>';
  });
  h += '</div>';
  // Step 2: prime implicant chart
  const ess = new Set(q.essential);
  const cols = q.chart_minterms;
  const coverCount = Object.fromEntries(cols.map(m => [m, q.primes.filter(p => p.minterms.includes(m)).length]));
  h += `<h3>Step 2 · Prime ${kind === 'sop' ? 'implicant' : 'implicate'} chart</h3>
    <p class="hint">Columns are the ${what} that must be covered (don't cares are left out). A circled mark means only one prime covers that column, so that prime is <b>essential</b> (shaded).</p>
    <div class="scroll"><table class="data"><thead><tr><th>Prime</th><th>Cube</th>${cols.map(m => `<th>${m}</th>`).join('')}</tr></thead><tbody>`;
  q.primes.forEach(p => {
    const e = ess.has(p.cube);
    h += `<tr class="${e ? 'ess' : ''}"><td class="left">${cubeHTML(p.cube, vars, kind)}${e ? ' <b>*</b>' : ''}</td><td>${p.cube}</td>` +
      cols.map(m => p.minterms.includes(m) ? `<td>${coverCount[m] === 1 ? '<span class="circle">✕</span>' : '✕'}</td>` : '<td></td>').join('') + '</tr>';
  });
  h += '</tbody></table></div>';
  h += `<p><b>Essential:</b> ${q.essential.length ? q.essential.map(c => cubeHTML(c, vars, kind)).join(', ') : 'none'}</p>`;
  // Step 3: Petrick
  if (q.petrick) {
    const P = q.petrick;
    h += `<h3>Step 3 · Cover the rest (Petrick's method)</h3>
      <p>Still uncovered: ${P.remaining.join(', ')}. Candidate primes:</p><ul>` +
      P.labels.map(l => `<li><b>${l.label}</b> = ${cubeHTML(l.cube, vars, kind)} <span class="muted">(${l.cube})</span></li>`).join('') + '</ul>';
    if (P.clauses.length <= 24) {
      const lab = i => P.labels[i].label;
      h += `<p style="font-family:var(--mono)">P = ${P.clauses.map(c => c.length > 1 ? '(' + c.map(lab).join(' + ') + ')' : lab(c[0])).join('')} = 1</p>`;
      if (P.products) h += `<p style="font-family:var(--mono)">Cheapest products: ${P.products.map(p => p.map(lab).join('')).join(' + ')}</p>`;
    }
    if (!q.exact) h += '<p class="warn">Search time limit reached; the best cover found is shown.</p>';
  } else {
    h += '<h3>Step 3 · Cover the rest</h3><p>The essential primes already cover every required term.</p>';
  }
  h += '<h3>Result</h3>';
  const mn = d.minimal[kind];
  h += exprBox(`Minimal ${kind.toUpperCase()}`, mn.expr, costMeta(mn.cost));
  mn.alternatives.forEach((a, i) => { h += exprBox(`alternative ${i + 2}`, a.expr); });
  $('#p-qm').innerHTML = h;
  bindQM(d);
}
function bindQM(d) { $$('#p-qm [data-k]').forEach(b => b.onclick = () => { state.qmKind = b.dataset.k; renderQM(d); }); }

// ---------------------------------------------------------------- expression forms

function renderForms(d) {
  const el = $('#p-forms');
  if (!d.expression) { el.innerHTML = ''; return; }
  const x = d.expression;
  let h = '<h3>Your expression</h3>' + exprBox('Parsed', x.original,
    `size ${x.stats.size} · depth ${x.stats.depth} · simplified form is ${x.stats.is_dnf ? '' : 'not '}a DNF and ${x.stats.is_cnf ? '' : 'not '}a CNF`);
  h += '<h3>Transformations (PyEDA)</h3>';
  for (const f of x.forms) {
    h += f.error ? `<div class="exprbox"><div class="lab">${esc(f.label)}</div><div class="val warn">${esc(f.error)}</div></div>`
      : exprBox(esc(f.label), f.expr);
  }
  h += '<p class="hint">DNF/CNF are equivalent but not necessarily minimal; see the Summary tab for minimal SOP/POS. The Blake canonical form is the OR of all prime implicants. Tseitin adds auxiliary variables and is only equisatisfiable.</p>';
  el.innerHTML = h;
}

// ---------------------------------------------------------------- properties

function renderProps(d) {
  const p = d.properties;
  let h = '<h3>Satisfiability</h3>';
  h += badge('Satisfiable', p.satisfiable) + badge('Tautology (always 1)', p.tautology) + badge('Contradiction (always 0)', p.contradiction);
  h += `<p>${p.satisfy_count} of ${p.rows} assignments make f = 1 (${(100 * p.satisfy_count / p.rows).toFixed(1)}%).</p>`;
  h += `<p>Depends on: <b>${p.support.length ? p.support.map(esc).join(', ') : 'no variables (constant)'}</b>` +
    (p.support.length < d.vars.length ? ` <span class="muted">(${d.vars.filter(v => !p.support.includes(v)).map(esc).join(', ')} unused)</span>` : '') + '</p>';
  h += '<h3>Post\'s functional-completeness classes</h3>';
  h += Object.entries(p.post).map(([k, v]) => badge(k, v)).join('');
  h += `<p>${p.functionally_complete_alone
    ? '<b>f is a Sheffer function</b>: it lies in none of the five classes, so f alone (with variables) can build every Boolean function, like NAND or NOR.'
    : 'f belongs to at least one class, so f alone is <b>not</b> functionally complete.'}</p>`;
  const sat = [];
  d.resolved.forEach((o, i) => { if (o === '1') sat.push(i); });
  h += '<h3>Satisfying assignments</h3>';
  if (!sat.length) h += '<p>None.</p>';
  else {
    h += '<div class="tt-wrap" style="max-height:320px"><table class="data"><thead><tr><th>#</th>' + d.vars.map(v => `<th>${esc(v)}</th>`).join('') + '</tr></thead><tbody>';
    sat.forEach(i => { h += `<tr><td class="muted">${i}${d.outputs[i] === '-' ? '<span class="vx">d</span>' : ''}</td>` + [...bits(i, d.n)].map(c => `<td>${c}</td>`).join('') + '</tr>'; });
    h += '</tbody></table></div>';
  }
  $('#p-props').innerHTML = h;
}

function renderVars(d) {
  let h = `<p class="hint">For each variable x: Shannon expansion f = x·f<sub>x</sub> + x'·f<sub>x'</sub>, cofactors,
    Boolean difference ∂f/∂x = f<sub>x</sub> ⊕ f<sub>x'</sub> (1 where x matters), smoothing ∃x f = f<sub>x</sub> + f<sub>x'</sub> and consensus ∀x f = f<sub>x</sub>·f<sub>x'</sub>.</p>`;
  h += '<div class="scroll"><table class="data"><thead><tr><th>x</th><th>f<sub>x</sub> (x=1)</th><th>f<sub>x\'</sub> (x=0)</th><th>∂f/∂x</th><th>∃x f</th><th>∀x f</th><th>Unateness</th></tr></thead><tbody>';
  for (const v of d.per_var) {
    h += `<tr><td><b>${esc(v.var)}</b></td>` + ['f1', 'f0', 'difference', 'exists', 'forall'].map(k => `<td class="left">${exprHTML(v[k])}</td>`).join('') + `<td>${v.unate}</td></tr>`;
  }
  h += '</tbody></table></div><h3>Shannon expansions</h3>';
  for (const v of d.per_var) h += exprBox(`about ${esc(v.var)}`, v.shannon);
  $('#p-vars').innerHTML = h;
}

// ---------------------------------------------------------------- circuit

function gatePath(type, x, y, w, h) {
  // type: 'and' | 'or'; (x,y) top-left
  if (type === 'and') return `M${x},${y} H${x + w / 2} A${w / 2},${h / 2} 0 0 1 ${x + w / 2},${y + h} H${x} Z`;
  return `M${x},${y} Q${x + w * 0.6},${y} ${x + w},${y + h / 2} Q${x + w * 0.6},${y + h} ${x},${y + h} Q${x + w * 0.3},${y + h / 2} ${x},${y} Z`;
}

function renderCircuit(d) {
  const kind = state.circuitKind;
  const mn = d.minimal[kind];
  const opt = (v, t) => `<button class="ghost ${kind === v ? 'on' : ''}" data-c="${v}">${t}</button>`;
  let h = `<div class="row">Realize: ${opt('sop', 'Minimal SOP (AND → OR)')} ${opt('pos', 'Minimal POS (OR → AND)')}</div>`;
  h += exprBox(`${esc(d.name)} =`, mn.expr, costMeta(mn.cost));
  h += `<div class="scroll">${drawCircuit(d.vars, kind, [{ name: d.name, cubes: mn.cubes }])}</div>`;
  $('#p-circuit').innerHTML = h;
  $$('#p-circuit [data-c]').forEach(b => b.onclick = () => { state.circuitKind = b.dataset.c; renderCircuit(d); });
}

// Two-level circuit; first-level gates are shared between outputs.
function drawCircuit(vars, kind, outputs) {
  const n = vars.length, full = '-'.repeat(n);
  const isConst = cubes => kind === 'sop'
    ? (cubes.length === 0 ? '0' : cubes.includes(full) ? '1' : null)
    : (cubes.length === 0 ? '1' : cubes.includes(full) ? '0' : null);
  const live = outputs.filter(o => isConst(o.cubes) === null);
  const sources = [];
  live.forEach(o => o.cubes.forEach(c => { if (!sources.includes(c)) sources.push(c); }));
  const g1 = kind === 'sop' ? 'and' : 'or', g2 = kind === 'sop' ? 'or' : 'and';
  const negChar = kind === 'sop' ? '0' : '1';
  const used = vars.map((_, i) => sources.some(c => c[i] !== '-'));
  const needNeg = vars.map((_, i) => sources.some(c => c[i] === negChar));
  const rails = [];
  let rx = 40;
  vars.forEach((v, i) => {
    if (!used[i]) return;
    rails.push({ i, neg: false, x: rx, label: v }); rx += 26;
    if (needNeg[i]) { rails.push({ i, neg: true, x: rx, label: v + "'" }); rx += 34; }
    rx += 12;
  });
  const railOf = (i, neg) => rails.find(r => r.i === i && r.neg === neg);
  const gx = rx + 40, gw = 46, top = 96;
  let y = top;
  const srcs = sources.map(c => {
    const ins = [...c].map((ch, i) => ch === '-' ? null : railOf(i, ch === negChar)).filter(Boolean);
    const gh = Math.max(34, ins.length * 14 + 6);
    const g = { cube: c, ins, y, h: gh, single: ins.length === 1, out: y + gh / 2 };
    y += gh + 18;
    return g;
  });
  const tapX = k => gx + gw + 18 + k * 12;
  const ox = tapX(Math.max(srcs.length, 1)) + 26;
  // output gates
  let oy = top;
  const outs = outputs.map(o => {
    const c = isConst(o.cubes);
    if (c !== null) { const r = { o, constVal: c, y: oy, h: 24 }; oy += 40; return r; }
    const ins = o.cubes.map(cb => sources.indexOf(cb));
    const h = ins.length > 1 ? Math.max(40, ins.length * 14 + 10) : 0;
    const want = ins.reduce((a, k) => a + srcs[k].out, 0) / ins.length - h / 2;
    const yy = Math.max(oy, want);
    oy = yy + Math.max(h, 20) + 22;
    return { o, ins, y: yy, h };
  });
  const H = Math.max(y, oy) + 20;
  const W = ox + gw + 110;
  let s = `<svg class="svg-circuit" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" stroke="currentColor" fill="none" stroke-width="1.6">`;
  const dot = (x, yy) => `<circle cx="${x}" cy="${yy}" r="2.6" fill="currentColor"/>`;
  const label = (x, yy, t) => `<text x="${x}" y="${yy + 5}" font-size="15" fill="currentColor" stroke="none" font-weight="700">${esc(t)}</text>`;
  for (const r of rails) {
    if (!r.neg) {
      s += `<text x="${r.x}" y="22" text-anchor="middle" font-size="14" fill="currentColor" stroke="none" font-weight="700">${esc(r.label)}</text>`;
      s += `<line x1="${r.x}" y1="28" x2="${r.x}" y2="${H - 10}"/>`;
    } else {
      const src = railOf(r.i, false);
      s += `<line x1="${src.x}" y1="40" x2="${r.x}" y2="40"/>${dot(src.x, 40)}`;
      s += `<path d="M${r.x - 8},44 L${r.x + 8},44 L${r.x},60 Z"/><circle cx="${r.x}" cy="63.5" r="3.5"/>`;
      s += `<line x1="${r.x}" y1="67" x2="${r.x}" y2="${H - 10}" />`;
      s += `<text x="${r.x + 6}" y="82" font-size="11" fill="var(--muted)" stroke="none">${esc(r.label)}</text>`;
    }
  }
  srcs.forEach(g => {
    if (g.single) {
      s += `<line x1="${g.ins[0].x}" y1="${g.out}" x2="${gx + gw}" y2="${g.out}"/>${dot(g.ins[0].x, g.out)}`;
      return;
    }
    s += `<path d="${gatePath(g1, gx, g.y, gw, g.h)}" fill="var(--card)"/>`;
    g.ins.forEach((r, k) => {
      const yy = g.y + (k + 1) * g.h / (g.ins.length + 1);
      s += `<line x1="${r.x}" y1="${yy}" x2="${gx + (g1 === 'or' ? 6 : 0)}" y2="${yy}"/>${dot(r.x, yy)}`;
    });
  });
  // wires from first level to outputs
  const fanout = srcs.map(() => 0);
  outs.forEach(r => { if (r.ins) r.ins.forEach(k => fanout[k]++); });
  outs.forEach(r => {
    if (r.constVal !== undefined) { s += label(ox, r.y + 12, `${r.o.name} = ${r.constVal}`); return; }
    if (r.ins.length === 1) {
      const k = r.ins[0], tx = tapX(k), py = r.y + 10;
      s += `<path d="M${gx + gw},${srcs[k].out} H${tx} V${py} H${ox + gw + 20}"/>`;
      if (fanout[k] > 1) s += dot(tx, srcs[k].out);
      s += label(ox + gw + 26, py, r.o.name);
      return;
    }
    s += `<path d="${gatePath(g2, ox, r.y, gw, r.h)}" fill="var(--card)"/>`;
    r.ins.forEach((k, p) => {
      const tx = tapX(k), py = r.y + (p + 1) * r.h / (r.ins.length + 1);
      s += `<path d="M${gx + gw},${srcs[k].out} H${tx} V${py} H${ox + (g2 === 'or' ? 8 : 0)}"/>`;
      if (fanout[k] > 1) s += dot(tx, srcs[k].out);
    });
    const my = r.y + r.h / 2;
    s += `<line x1="${ox + gw}" y1="${my}" x2="${ox + gw + 20}" y2="${my}"/>` + label(ox + gw + 26, my, r.o.name);
  });
  return s + '</svg>';
}

// ---------------------------------------------------------------- ladder diagram (LD)

// Build a series/parallel tree of contacts from cubes.
// SOP: parallel branches, each a series of contacts.  POS: series of parallel groups.
function ldTree(cubes, kind, vars) {
  const n = vars.length, full = '-'.repeat(n);
  if (kind === 'sop') {
    if (!cubes.length) return { t: 'open' };
    if (cubes.includes(full)) return { t: 'wire' };
  } else {
    if (!cubes.length) return { t: 'wire' };
    if (cubes.includes(full)) return { t: 'open' };
  }
  const lits = (c, nc) => [...c].map((ch, i) => ch === '-' ? null
    : { t: 'contact', v: vars[i], nc: kind === 'sop' ? ch === '0' : ch === '1' }).filter(Boolean);
  const wrap = (t, xs) => xs.length === 1 ? xs[0] : { t, xs };
  return kind === 'sop'
    ? wrap('par', cubes.map(c => wrap('ser', lits(c))))
    : wrap('ser', cubes.map(c => wrap('par', lits(c))));
}

function ldSize(nd) {
  if (nd.t === 'contact' || nd.t === 'wire' || nd.t === 'open') return (nd.w = 1, nd.h = 1, nd);
  nd.xs.forEach(ldSize);
  if (nd.t === 'ser') { nd.w = nd.xs.reduce((a, c) => a + c.w, 0); nd.h = Math.max(...nd.xs.map(c => c.h)); }
  else { nd.w = Math.max(...nd.xs.map(c => c.w)); nd.h = nd.xs.reduce((a, c) => a + c.h, 0); }
  return nd;
}

const LD_U = 84, LD_R = 62;   // cell width, row height

// draw node with its top-left at (x, y), stretched to width w units; connection runs along the top row
function ldDraw(nd, x, y, w) {
  const cy = y + LD_R / 2 + 8, X2 = x + w * LD_U;
  const line = (x1, y1, x2, y2) => `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}"/>`;
  let s = '';
  if (nd.t === 'wire') return line(x, cy, X2, cy);
  if (nd.t === 'open') {
    return line(x, cy, x + 18, cy) + line(X2 - 18, cy, X2, cy) +
      `<text x="${(x + X2) / 2}" y="${cy + 4}" text-anchor="middle" font-size="11" fill="var(--muted)" stroke="none">no path (always off)</text>`;
  }
  if (nd.t === 'contact') {
    const mx = x + LD_U / 2;
    s += line(x, cy, mx - 9, cy) + line(mx + 9, cy, X2, cy);
    s += line(mx - 9, cy - 13, mx - 9, cy + 13) + line(mx + 9, cy - 13, mx + 9, cy + 13);
    if (nd.nc) s += line(mx - 13, cy + 13, mx + 13, cy - 13);
    s += `<text x="${mx}" y="${cy - 19}" text-anchor="middle" font-size="13" font-weight="700" fill="currentColor" stroke="none">${esc(nd.v)}</text>`;
    s += `<text x="${mx}" y="${cy + 27}" text-anchor="middle" font-size="9.5" fill="var(--muted)" stroke="none">${nd.nc ? 'NC' : 'NO'}</text>`;
    return s;
  }
  if (nd.t === 'ser') {
    let cx = x;
    nd.xs.forEach(c => { s += ldDraw(c, cx, y, c.w); cx += c.w * LD_U; });
    if (cx < X2) s += line(cx, cy, X2, cy);
    return s;
  }
  // parallel: stack children, join them with vertical bars at both ends
  let cyy = y, lastCy = cy;
  nd.xs.forEach(c => {
    s += ldDraw(c, x, cyy, w);
    lastCy = cyy + LD_R / 2 + 8;
    cyy += c.h * LD_R;
  });
  s += line(x, cy, x, lastCy) + line(X2, cy, X2, lastCy);
  return s;
}

function ldST(cubes, kind, vars, name) {
  const tree = ldTree(cubes, kind, vars);
  const f = nd => {
    if (nd.t === 'wire') return 'TRUE';
    if (nd.t === 'open') return 'FALSE';
    if (nd.t === 'contact') return nd.nc ? `NOT ${nd.v}` : nd.v;
    const parts = nd.xs.map(c => (c.t === 'contact' ? f(c) : `(${f(c)})`));
    return parts.join(nd.t === 'ser' ? ' AND ' : ' OR ');
  };
  return `${name} := ${f(tree)};`;
}

function ldKind(src) { return src === 'pos' || src === 'cpos' ? 'pos' : 'sop'; }

// cubes + display expression for function k under a ladder source
function ldSource(D, k, src) {
  const f = D.functions[k];
  if (src === 'csop') return { cubes: f.minterms.map(i => bits(i, D.n)), expr: f.canonical.sop };
  if (src === 'cpos') return { cubes: f.maxterms.map(i => bits(i, D.n)), expr: f.canonical.pos };
  if (src === 'joint') return { cubes: D.multi.sop.functions[k].cubes, expr: D.multi.sop.functions[k].expr };
  return { cubes: f.minimal[src].cubes, expr: f.minimal[src].expr };
}

function renderLD(D) {
  const el = $('#p-ld');
  const src = (state.ldSrc === 'joint' && !D.multi) ? 'sop' : state.ldSrc;
  const kind = ldKind(src);
  const opt = (v, t) => `<button class="ghost ${src === v ? 'on' : ''}" data-ld="${v}">${t}</button>`;
  let h = `<div class="row">Before minimization: ${opt('csop', 'Canonical SOP (Σm, sum of minterms)')} ${opt('cpos', 'Canonical POS (ΠM, product of maxterms)')}</div>
    <div class="row">After minimization: ${opt('sop', 'Minimal SOP (parallel branches)')} ${opt('pos', 'Minimal POS (series of parallel groups)')}
    ${D.multi ? opt('joint', 'Joint SOP (shared terms)') : ''}</div>
    <p class="hint">PLC ladder logic: one rung per output. <b>—| |—</b> is a normally-open (NO) contact, closed when the input is 1.
    <b>—|/|—</b> is a normally-closed (NC) contact, closed when the input is 0 (a complemented literal). Contacts in series are AND,
    parallel branches are OR, and <b>—( )—</b> is the output coil. Canonical rungs use every variable in every branch
    (one branch per minterm, or one parallel group per maxterm) and leave don't cares out; minimal rungs resolve
    don't cares the way the minimizer used them.</p>`;
  const rungs = D.functions.map((f, k) => {
    const { cubes, expr } = ldSource(D, k, src);
    return { name: f.name, cubes, expr, tree: ldSize(ldTree(cubes, kind, D.vars)) };
  });
  const maxW = Math.max(...rungs.map(r => r.tree.w));
  const LX = 34, TX = LX + 26, coilX = TX + maxW * LD_U + 40, RX = coilX + 110;
  const W = RX + 20;
  let y = 10, body = '';
  rungs.forEach((r, i) => {
    const tY = y + 22;
    body += `<text x="${TX}" y="${y + 12}" font-size="12" fill="var(--muted)" stroke="none">Rung ${i + 1}: ${esc(r.name)} = ${esc(exprText(r.expr))}</text>`;
    body += `<text x="${LX - 22}" y="${tY + LD_R / 2 + 12}" font-size="12" fill="var(--muted)" stroke="none">${i + 1}</text>`;
    const cy = tY + LD_R / 2 + 8;
    body += `<line x1="${LX}" y1="${cy}" x2="${TX}" y2="${cy}"/>`;
    body += ldDraw(r.tree, TX, tY, maxW);
    const cx = coilX + 30;
    body += `<line x1="${TX + maxW * LD_U}" y1="${cy}" x2="${cx - 14}" y2="${cy}"/>`;
    body += `<path d="M${cx - 8},${cy - 14} Q${cx - 16},${cy} ${cx - 8},${cy + 14}"/><path d="M${cx + 8},${cy - 14} Q${cx + 16},${cy} ${cx + 8},${cy + 14}"/>`;
    body += `<text x="${cx}" y="${cy - 20}" text-anchor="middle" font-size="13" font-weight="700" fill="var(--accent)" stroke="none">${esc(r.name)}</text>`;
    body += `<line x1="${cx + 14}" y1="${cy}" x2="${RX}" y2="${cy}"/>`;
    y = tY + r.tree.h * LD_R + 26;
  });
  const H = y;
  let svg = `<svg class="svg-circuit" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" stroke="currentColor" fill="none" stroke-width="1.8">`;
  svg += `<line x1="${LX}" y1="4" x2="${LX}" y2="${H - 4}" stroke-width="4"/><line x1="${RX}" y1="4" x2="${RX}" y2="${H - 4}" stroke-width="4"/>`;
  svg += body + '</svg>';
  h += `<div class="scroll">${svg}</div>`;
  const contacts = rungs.reduce((a, r) => a + r.cubes.reduce((b, c) => b + (c.length - c.split('-').length + 1), 0), 0);
  const nc = rungs.reduce((a, r) => a + r.cubes.reduce((b, c) => b + [...c].filter(ch => ch === (kind === 'sop' ? '0' : '1')).length, 0), 0);
  h += `<p class="muted" style="font-size:13px">${rungs.length} rung${rungs.length === 1 ? '' : 's'} · ${contacts} contacts (${contacts - nc} NO, ${nc} NC) · ${rungs.length} coil${rungs.length === 1 ? '' : 's'}</p>`;
  // before vs after
  const forms = [['csop', 'Canonical SOP (before)'], ['cpos', 'Canonical POS (before)'],
    ['sop', 'Minimal SOP (after)'], ['pos', 'Minimal POS (after)']].concat(D.multi ? [['joint', 'Joint SOP (after)']] : []);
  const stats = forms.map(([v, lab]) => {
    let c = 0, ncc = 0, br = 0;
    D.functions.forEach((f, k) => {
      const cubes = ldSource(D, k, v).cubes, kk = ldKind(v);
      cubes.forEach(cb => { c += [...cb].filter(ch => ch !== '-').length; ncc += [...cb].filter(ch => ch === (kk === 'sop' ? '0' : '1')).length; });
      br += cubes.length;
    });
    return { v, lab, c, ncc, br };
  });
  const base = Math.min(stats[0].c, stats[1].c);
  h += `<h3>Before vs. after minimization</h3><table class="data"><thead><tr><th>Ladder form</th><th>${'Branches / groups'}</th><th>Contacts</th><th>NO</th><th>NC</th><th>vs. best canonical</th></tr></thead><tbody>` +
    stats.map(t => `<tr class="${t.v === src ? 'ess' : ''}"><td class="left"><button class="ghost ${t.v === src ? 'on' : ''}" data-ld="${t.v}">${t.lab}</button></td>
      <td>${t.br}</td><td>${t.c}</td><td>${t.c - t.ncc}</td><td>${t.ncc}</td>
      <td class="${t.c < base ? 'chk' : ''}">${t.v[0] === 'c' ? '—' : (t.c < base ? `−${base - t.c} (${Math.round(100 * (base - t.c) / Math.max(base, 1))}%)` : t.c === base ? '0' : '+' + (t.c - base))}</td></tr>`).join('') +
    '</tbody></table>';
  const st = rungs.map(r => ldST(r.cubes, kind, D.vars, r.name)).join('\n');
  h += `<h3>Structured Text (IEC 61131-3)</h3><div class="exprbox"><div class="val"><pre style="margin:0">${esc(st)}</pre></div>
    <button class="copy" title="Copy" data-copy="${esc(st)}">⧉</button></div>`;
  el.innerHTML = h;
  $$('[data-ld]', el).forEach(b => b.onclick = () => { state.ldSrc = b.dataset.ld; renderLD(D); });
}

// ---------------------------------------------------------------- multi-output

function renderMulti(D) {
  const el = $('#p-multi');
  if (!D.multi) { el.innerHTML = ''; return; }
  const kind = state.multiKind, M = D.multi[kind], vars = D.vars;
  const opt = (v, t) => `<button class="ghost ${kind === v ? 'on' : ''}" data-mk="${v}">${t}</button>`;
  let h = `<div class="row">Shared form: ${opt('sop', 'SOP (shared AND terms)')} ${opt('pos', 'POS (shared OR terms)')}</div>`;
  h += `<p class="hint">All ${D.functions.length} outputs are minimized <b>together</b> with Espresso's multi-output mode, so one
    ${kind === 'sop' ? 'AND' : 'OR'} gate can feed several outputs. A shared term can be bigger than the term each function
    would use alone, but the whole circuit gets cheaper. Each function's own exact minimum is in its Summary tab.</p>`;
  h += '<h3>Jointly minimized outputs</h3>';
  M.functions.forEach(f => { h += exprBox(`${esc(f.name)} =`, f.expr, `${f.cubes.length} term${f.cubes.length === 1 ? '' : 's'}`); });
  h += `<h3>${kind === 'sop' ? 'Product' : 'Sum'} terms</h3><div class="scroll"><table class="data"><thead><tr><th>Term</th><th>Cube</th>` +
    D.functions.map(f => `<th>${esc(f.name)}</th>`).join('') + '</tr></thead><tbody>';
  M.terms.forEach(t => {
    const shared = t.used_by.length > 1;
    h += `<tr class="${shared ? 'ess' : ''}"><td class="left">${exprHTML(t.expr)}${shared ? ' <b>shared</b>' : ''}</td><td>${t.cube}</td>` +
      D.functions.map(f => `<td>${t.used_by.includes(f.name) ? '<span class="chk">●</span>' : ''}</td>`).join('') + '</tr>';
  });
  h += '</tbody></table></div>';
  const j = M.cost, sp = M.separate_cost;
  const row = (lab, a, b) => `<tr><td class="left">${lab}</td><td>${a}</td><td>${b}</td><td class="${a < b ? 'chk' : ''}">${a < b ? '−' + (b - a) : a === b ? '0' : '+' + (a - b)}</td></tr>`;
  h += `<h3>Cost: joint vs. separately minimized</h3>
    <table class="data"><thead><tr><th>Measure</th><th>Joint</th><th>Separate</th><th>Saving</th></tr></thead><tbody>
    ${row('Distinct ' + (kind === 'sop' ? 'product' : 'sum') + ' terms', j.distinct_terms, sp.distinct_terms)}
    ${row('Gates (two-level, excl. inverters)', j.gates, sp.gates)}
    ${row('Gate inputs', j.gate_inputs, sp.gate_inputs)}</tbody></table>
    <p class="hint">"Separate" uses each function's exact minimal ${kind.toUpperCase()}, sharing only terms that happen to be identical. Espresso is a heuristic, so joint is usually but not always cheaper.</p>`;
  if (D.n <= 6) {
    h += `<h3>K-maps side by side (joint ${kind.toUpperCase()})</h3>` +
      '<p class="hint">Each shared term has the same color on every map. Hover a legend term to highlight it; click a cell to edit that output.</p>' +
      kmapsAllHTML(D, kind === 'sop' ? 'jsop' : 'jpos');
  }
  h += '<h3>Shared-gate circuit</h3>';
  h += `<div class="scroll">${drawCircuit(vars, kind, M.functions)}</div>`;
  el.innerHTML = h;
  $$('[data-mk]', el).forEach(b => b.onclick = () => { state.multiKind = b.dataset.mk; renderMulti(D); });
  bindKmapEvents(el);
}

// ---------------------------------------------------------------- BDD

async function renderBDD(d) {
  const el = $('#p-bdd');
  if (!d.bdd) { el.innerHTML = `<p class="warn">${esc(d.bdd_error || 'No BDD')}</p>`; return; }
  el.innerHTML = `<p class="hint">Reduced ordered binary decision diagram from PyEDA. Dashed edges are the 0 branch, solid edges the 1 branch.</p><div id="bdd-svg">Rendering…</div>
    <details class="help"><summary>Graphviz DOT source</summary><pre>${esc(d.bdd)}</pre></details>`;
  try {
    if (!window.Viz) throw new Error('Graphviz renderer (viz.js) not loaded; are you offline?');
    const viz = await Viz.instance();
    const dot = d.bdd.replace('graph BDD {', 'graph BDD { bgcolor="transparent"; node [fontname="Helvetica"]; edge [fontname="Helvetica"];');
    const svg = viz.renderSVGElement(dot);
    const box = $('#bdd-svg');
    box.innerHTML = '';
    box.appendChild(svg);
  } catch (e) { $('#bdd-svg').innerHTML = `<p class="warn">${esc(e.message)}</p>`; }
}

// ---------------------------------------------------------------- equivalence

async function runEquiv() {
  showError('');
  const out = $('#eq-out');
  try {
    const r = await api('/api/equiv', { a: $('#eq-a').value, b: $('#eq-b').value, single_letter: $('#single').checked });
    let h = r.equivalent ? '<p class="eq-yes">✓ Equivalent</p>' : `<p class="eq-no">✗ Not equivalent: they differ on ${r.difference_count} of ${r.rows} assignments</p>`;
    h += exprBox('Left (minimal SOP)', r.a_min) + exprBox('Right (minimal SOP)', r.b_min);
    if (!r.equivalent) {
      h += '<table class="data"><thead><tr>' + r.vars.map(v => `<th>${esc(v)}</th>`).join('') + '<th>left</th><th>right</th></tr></thead><tbody>';
      r.differences.forEach(x => { h += '<tr>' + [...x.bits].map(c => `<td>${c}</td>`).join('') + `<td>${x.a}</td><td>${x.b}</td></tr>`; });
      h += '</tbody></table>';
      if (r.difference_count > r.differences.length) h += `<p class="muted">…first ${r.differences.length} shown</p>`;
    }
    out.innerHTML = h;
  } catch (e) { showError(e.message); }
}

// ---------------------------------------------------------------- wiring

function tabs(navSel, onChange) {
  const nav = $(navSel);
  const panes = $$(':scope > .tab-pane', nav.parentElement);
  nav.addEventListener('click', e => {
    const b = e.target.closest('button[data-tab]');
    if (!b) return;
    $$('button', nav).forEach(x => x.classList.toggle('active', x === b));
    panes.forEach(p => p.classList.toggle('active', p.dataset.pane === b.dataset.tab));
    onChange && onChange(b.dataset.tab);
  });
}

function setup() {
  tabs('#input-tabs');
  tabs('#result-tabs');
  const sel = $('#notation');
  sel.value = state.notation;
  sel.onchange = () => { state.notation = sel.value; localStorage.setItem('notation', sel.value); renderAll(); };

  const ex = $('#examples');
  EXAMPLES.forEach(([t, e]) => ex.insertAdjacentHTML('beforeend', `<option value="${esc(e)}">${esc(t)}: ${esc(e.replace(/\n/g, "  ;  "))}</option>`));
  ex.onchange = () => { if (ex.value) { $('#expr').value = ex.value; ex.value = ''; runExpr(); } };

  const runExpr = () => analyze({ mode: 'expr', expr: $('#expr').value, vars: $('#expr-vars').value, single_letter: $('#single').checked });
  $('#go-expr').onclick = runExpr;
  $('#expr').onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runExpr(); } };
  const growExpr = () => { const t = $('#expr'); t.rows = Math.min(8, Math.max(2, t.value.split('\n').length)); };
  $('#expr').addEventListener('input', growExpr);

  // rows of (name, terms, don't cares) for the Σm / ΠM tabs
  const addRow = (p, name = '', terms = '', dc = '') => {
    const box = $(`#${p}-rows`);
    const sym = box.dataset.sym, dsym = box.dataset.dsym;
    const row = document.createElement('div');
    row.className = 'row';
    row.innerHTML = `<input class="fname" placeholder="name" value="${esc(name)}">
      <label class="grow">= ${sym}( <input class="big terms" value="${esc(terms)}" placeholder="0,1,3-5"> )</label>
      <label class="grow">${dsym === 'd' ? '+' : '·'} ${dsym}( <input class="big dc" value="${esc(dc)}" placeholder="don't cares"> )</label>
      <button class="ghost rm" title="Remove this function">✕</button>`;
    row.querySelector('.rm').onclick = () => { if ($$('.row', box).length > 1) row.remove(); };
    $$('input', row).forEach(i => i.onkeydown = e => { if (e.key === 'Enter') runTerms(p === 'm' ? 'minterms' : 'maxterms', p); });
    box.appendChild(row);
  };
  const nextName = p => {
    const used = $$(`#${p}-rows .fname`).map(i => i.value.trim());
    return ['F', 'G', 'H', 'K', 'L', 'P', 'Q', 'R'].find(x => !used.includes(x)) || '';
  };
  ['m', 'M'].forEach(p => {
    addRow(p, 'F', $(`#${p}-rows`).dataset.init);
    $(`#${p}-add`).onclick = () => addRow(p, nextName(p));
  });
  const runTerms = (mode, p) => analyze({ mode, vars: $(`#${p}-vars`).value, nvars: +$(`#${p}-n`).value,
    functions: $$(`#${p}-rows .row`).map(r => ({ name: $('.fname', r).value, terms: $('.terms', r).value, dontcares: $('.dc', r).value })) });
  $('#go-min').onclick = () => runTerms('minterms', 'm');
  $('#go-max').onclick = () => runTerms('maxterms', 'M');
  ['m', 'M'].forEach(p => {
    $(`#${p}-n`).oninput = () => {
      const n = +$(`#${p}-n`).value;
      if (n >= 1 && n <= 8) $(`#${p}-vars`).value = 'ABCDEFGH'.slice(0, n).split('').join(',');
    };
  });

  $('#go-edit').onclick = () => {
    const vars = $('#e-vars').value.split(/[,\s]+/).filter(Boolean);
    if (vars.length < 1 || vars.length > 8) { showError('Use 1 to 8 variables'); return; }
    const fill = $('#e-fill').value;
    const outs = $('#e-outs').value.split(/[,\s]+/).filter(Boolean);
    const names = outs.length ? outs : ['F'];
    analyze({ mode: 'table', vars: vars.join(','),
      functions: names.map(name => ({ name, outputs: Array(1 << vars.length).fill(fill) })) });
    $('#result-tabs [data-tab="kmap"]').click();
  };

  $('#go-eq').onclick = runEquiv;
  $$('#eq-a, #eq-b').forEach(i => i.onkeydown = e => { if (e.key === 'Enter') runEquiv(); });

  document.addEventListener('click', e => {
    const b = e.target.closest('.copy');
    if (!b) return;
    navigator.clipboard.writeText(b.dataset.copy).then(() => { b.textContent = '✓'; setTimeout(() => b.textContent = '⧉', 900); });
  });

  // re-render once KaTeX arrives so math notation looks right
  window.addEventListener('load', () => { if (state.notation === 'math') renderAll(); });

  // shareable links: ?expr=...&vars=...&tab=kmap  or  ?m=0,1,5&d=2&n=4 (repeat m/d/name for more outputs)
  const q = new URLSearchParams(location.search);
  const tab = q.get('tab');
  if (['sop', 'pos', 'joint', 'csop', 'cpos'].includes(q.get('ld'))) state.ldSrc = q.get('ld');
  if (q.get('all') === '1') { state.kmapAll = true; state.kmapOverlay = 'jsop'; }
  let first;
  if (q.get('m') !== null) {
    const ms = q.getAll('m'), ds = q.getAll('d'), ns = q.getAll('name');
    first = analyze({ mode: 'minterms', nvars: +(q.get('n') || 4), vars: q.get('vars') || '',
      functions: ms.map((m, i) => ({ name: ns[i] || '', terms: m, dontcares: ds[i] || '' })) });
  } else {
    if (q.get('expr')) { $('#expr').value = q.get('expr'); growExpr(); }
    if (q.get('vars')) $('#expr-vars').value = q.get('vars');
    first = runExpr();
  }
  first.then(() => { if (tab) { const b = $(`#result-tabs [data-tab="${tab}"]`); if (b) b.click(); } });
}

setup();
