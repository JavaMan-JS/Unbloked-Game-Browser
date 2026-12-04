/* ==UserScript==
// @name         WS DevTools
// @namespace    wsdt
// @version      1.0
// @match        *://*/*
// @run-at       document-start
// @grant        none
// ==/UserScript== */
(() => {
'use strict';
if (window.__wsdt) { window.__wsdt.toggle(); return; }

const NativeWS = window.WebSocket;
if (!NativeWS) return console.warn('no WebSocket');
const nativeSend = NativeWS.prototype.send;
const nativeClose = NativeWS.prototype.close;
const enc = new TextEncoder();

const S = { sockets: [], selected: null, rules: [], paused: [],
  breakpoints: false, tab: 'sockets', draft: '', filter: '', maxFrames: 1500 };
let uid = 1, lastSig = '';

/* ---------------- utils ---------------- */
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const fmtTime = t => new Date(t).toLocaleTimeString('en-GB',{hour12:false}) + '.' + String(t % 1000).padStart(3,'0');
const abToHex = b => Array.from(new Uint8Array(b), x => x.toString(16).padStart(2,'0')).join('');
function hexToAb(h){ h = h.replace(/[^0-9a-f]/gi,''); if (h.length % 2) h = '0'+h;
  const u = new Uint8Array(h.length/2); for (let i=0;i<u.length;i++) u[i]=parseInt(h.substr(i*2,2),16); return u.buffer; }
function b64ToAb(s){ const bin = atob(s.trim()), u = new Uint8Array(bin.length);
  for (let i=0;i<bin.length;i++) u[i]=bin.charCodeAt(i); return u.buffer; }
function toBuf(d){ if (d instanceof ArrayBuffer) return d;
  if (ArrayBuffer.isView(d)) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength); return null; }
function describe(d){
  if (typeof d === 'string') return d;
  const b = toBuf(d); if (b) return '0x' + abToHex(b);
  if (typeof Blob !== 'undefined' && d instanceof Blob) return `<Blob ${d.size}B>`;
  return String(d); }
function payloadSize(d){
  if (typeof d === 'string') return enc.encode(d).length;
  const b = toBuf(d); if (b) return b.byteLength;
  if (typeof Blob !== 'undefined' && d instanceof Blob) return d.size; return 0; }

/* ---------------- rules ---------------- */
function applyRules(data, rec) {
  if (typeof data !== 'string' || !S.rules.length) return data;
  let out = data;
  for (const r of S.rules) {
    if (!r.enabled || r.dir !== 'out') continue;
    if (r.socket && r.socket !== '*' && !rec.url.includes(r.socket)) continue;
    try {
      if (r.mode === 'regex') out = out.replace(new RegExp(r.find, r.flags || 'g'), r.replace);
      else if (r.mode === 'js') out = new Function('data','frame','rec', r.replace)(out, null, rec) ?? out;
      else out = out.split(r.find).join(r.replace);
    } catch (e) { console.warn('[wsdt] rule failed', e); }
  }
  return out;
}

/* ---------------- interception ---------------- */
let pending = false;
function schedule(dirty) {
  if (dirty) S.dirty = true;
  if (pending) return; pending = true;
  requestAnimationFrame(() => { pending = false; paint(); });
}
function logFrame(rec, dir, data) {
  rec.frames.push({ id: uid++, dir, t: Date.now(), size: payloadSize(data), text: describe(data), raw: data });
  if (rec.frames.length > S.maxFrames) rec.frames.splice(0, rec.frames.length - S.maxFrames);
  schedule(false);
}

class WS extends NativeWS {
  constructor(url, protocols) {
    protocols === undefined ? super(url) : super(url, protocols);
    const rec = { id: uid++, url: String(url), protocols: protocols ?? null, ws: this,
                  frames: [], state: 'connecting' };
    this.__rec = rec;
    S.sockets.push(rec);
    if (!S.selected) S.selected = rec;
    this.addEventListener('open',  () => { rec.state = 'open'; schedule(true); });
    this.addEventListener('close', e => { rec.state = 'closed';
      logFrame(rec, 'sys', `close code=${e.code} reason=${e.reason || ''} clean=${e.wasClean}`); });
    this.addEventListener('error', () => logFrame(rec, 'sys', 'error'));
    this.addEventListener('message', e => logFrame(rec, 'in', e.data));
    logFrame(rec, 'sys', 'open ' + rec.url);
    return this;
  }
  send(data) {
    if (this.readyState !== 1) return nativeSend.call(this, data);   // CONNECTING/CLOSING
    const out = applyRules(data, this.__rec);
    logFrame(this.__rec, 'out', out);
    if (S.breakpoints) { S.paused.push({ id: uid++, rec: this.__rec, data: out, t: Date.now() });
      schedule(true); return; }
    return nativeSend.call(this, out);
  }
  close(code, reason) {
    logFrame(this.__rec, 'sys', 'closing' + (code !== undefined ? ' code=' + code : ''));
    return code === undefined ? nativeClose.call(this) : nativeClose.call(this, code, reason);
  }
}
Object.defineProperty(window, 'WebSocket', { value: WS, configurable: true, writable: true });

/* ---------------- UI ---------------- */
const host = document.createElement('div');
host.id = '__wsdt';
document.documentElement.appendChild(host);
const root = host.attachShadow({ mode: 'open' });

root.innerHTML = `
<style>
  *{box-sizing:border-box}
  #fab{position:fixed;right:12px;bottom:12px;width:40px;height:40px;border-radius:50%;background:#1f6feb;
       color:#fff;font:700 12px ui-monospace,monospace;display:grid;place-items:center;cursor:pointer;
       box-shadow:0 4px 12px #0006;z-index:2147483647;user-select:none}
  #panel{position:fixed;right:12px;bottom:60px;width:480px;height:450px;min-width:340px;min-height:260px;
         resize:both;overflow:hidden;display:flex;flex-direction:column;background:#0d1117;color:#c9d1d9;
         border:1px solid #30363d;border-radius:8px;box-shadow:0 8px 30px #000a;
         font:12px/1.45 ui-monospace,Menlo,Consolas,monospace;z-index:2147483647}
  #panel[hidden]{display:none}
  .hdr{display:flex;gap:6px;align-items:center;padding:6px 8px;background:#161b22;border-bottom:1px solid #30363d}
  .hdr b{color:#58a6ff}
  .hdr select{flex:1;min-width:0}
  .tabs{display:flex;gap:2px;padding:4px 6px 0;background:#161b22;border-bottom:1px solid #30363d}
  .tabs button{background:none;border:0;color:#8b949e;padding:4px 8px;border-radius:5px 5px 0 0;cursor:pointer;font:inherit}
  .tabs button.on{background:#0d1117;color:#e6edf3}
  .body{flex:1;overflow:auto;padding:8px}
  input,select,textarea,button{font:inherit;color:inherit;background:#0d1117;border:1px solid #30363d;
       border-radius:4px;padding:3px 6px}
  input[type=checkbox]{width:auto;padding:0}
  textarea{width:100%;min-height:70px;resize:vertical;white-space:pre}
  button{cursor:pointer;background:#21262d}
  button:hover{background:#30363d}
  .row{display:flex;gap:6px;align-items:center;margin-bottom:6px}
  .hint{color:#8b949e;font-size:11px;margin:4px 0}
  .list{display:flex;flex-direction:column;gap:4px}
  .sock{display:flex;gap:6px;align-items:center;padding:4px;border:1px solid #21262d;border-radius:4px}
  .sock.sel{border-color:#1f6feb;background:#0b1b33}
  .sock .url{flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
  .badge{padding:0 5px;border-radius:999px;font-size:10px;text-transform:uppercase}
  .badge.open{background:#1a7f37;color:#fff}
  .badge.connecting{background:#9e6a03;color:#fff}
  .badge.closed{background:#6e7681;color:#fff}
  .badge.in{background:#1f6feb;color:#fff}
  .badge.out{background:#8957e5;color:#fff}
  .badge.sys{background:#6e7681;color:#fff}
  .fr{display:flex;gap:6px;padding:2px 0;border-bottom:1px solid #161b22}
  .fr .t{color:#6e7681;white-space:nowrap}
  .fr .x{flex:1;overflow-wrap:anywhere;white-space:pre-wrap;max-height:90px;overflow:auto}
  .paused{border:1px solid #9e6a03;border-radius:4px;padding:6px;margin-bottom:6px}
  .rule{display:grid;grid-template-columns:auto auto 1fr 1fr auto;gap:4px;align-items:center;margin-bottom:4px}
  .tabbody{display:flex;flex-direction:column;gap:6px;height:100%}
  #calcout{white-space:pre-wrap;background:#161b22;padding:6px;border-radius:4px;min-height:40px;margin:0}
</style>
<div id="fab" title="WS DevTools">WS</div>
<div id="panel">
  <div class="hdr">
    <b>WS</b>
    <select id="socksel"></select>
    <label title="hold outgoing frames"><input type="checkbox" id="bp"> hold</label>
    <span id="stat" class="hint"></span>
    <button id="min">–</button>
  </div>
  <div class="tabs">
    <button data-tab="sockets">Sockets</button><button data-tab="send">Send</button>
    <button data-tab="rules">Rules</button><button data-tab="calc">Calc</button>
    <button data-tab="log">Log</button>
  </div>
  <div class="body" id="body"></div>
</div>`;

const $ = s => root.querySelector(s);
const panel = $('#panel'), body = $('#body');

/* ---------------- render ---------------- */
function paint() {
  const sel = $('#socksel');
  const sig = S.sockets.map(s => s.id + s.state).join('|');
  if (root.activeElement !== sel && sig !== lastSig) {
    lastSig = sig;
    sel.innerHTML = S.sockets.length
      ? S.sockets.map(s => `<option value="${s.id}" ${s === S.selected ? 'selected' : ''}>${esc(s.url.slice(0,60))} · ${s.state}</option>`).join('')
      : '<option>no sockets</option>';
  }
  $('#stat').textContent = `${S.sockets.length} sock · ${S.selected ? S.selected.frames.length + ' fr' : '—'}`;
  $('#bp').checked = S.breakpoints;
  root.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === S.tab));
  if (S.dirty) { S.dirty = false; renderBody(); }
  else if (S.tab === 'log') renderFrames();
}

function renderBody() {
  switch (S.tab) {
    case 'sockets': body.innerHTML = tabSockets(); break;
    case 'send':    body.innerHTML = tabSend();    break;
    case 'rules':   body.innerHTML = tabRules();   break;
    case 'calc':    body.innerHTML = tabCalc();    break;
    case 'log':     body.innerHTML = tabLog(); renderFrames(); break;
  }
}

function tabSockets() {
  const rows = S.sockets.map(s => `
    <div class="sock ${s === S.selected ? 'sel' : ''}">
      <span class="badge ${s.state}">${s.state}</span>
      <span class="url" title="${esc(s.url)}">${esc(s.url)}</span>
      <span class="hint">${s.frames.length}</span>
      <button data-act="use" data-id="${s.id}">use</button>
      <button data-act="close" data-id="${s.id}" ${s.state === 'closed' ? 'disabled' : ''}>close</button>
    </div>`).join('') || '<div class="hint">No sockets yet (open one below).</div>';
  return `<div class="tabbody">
    <div class="row">
      <input id="newurl" placeholder="wss://example.com/socket" style="flex:1">
      <input id="newproto" placeholder="protocols" style="width:90px">
      <button data-act="open">open</button>
    </div>
    <div class="hint">Only sockets created <b>after</b> injection are tracked.</div>
    <div class="list">${rows}</div></div>`;
}

function tabSend() {
  return `<div class="tabbody">
    <div class="row">
      <select id="enc">
        <option value="text">text</option><option value="json">json</option>
        <option value="b64">base64→bin</option><option value="hex">hex→bin</option>
      </select>
      <label><input type="checkbox" id="batch"> 1 frame / line</label>
      <input id="delay" type="number" value="50" style="width:64px" title="delay ms">
    </div>
    <textarea id="payload" style="min-height:110px" placeholder='{"type":"ping"}'>${esc(S.draft)}</textarea>
    <div class="row">
      <button data-act="send">send → selected</button>
      <button data-act="sendall">send → all open</button>
    </div>
    <div class="hint" id="sendmsg"></div></div>`;
}

function tabRules() {
  const paused = S.paused.map(p => `
    <div class="paused">
      <div class="row">
        <span class="badge out">held</span>
        <span style="flex:1;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.rec.url)}</span>
        <button data-act="release" data-pid="${p.id}">send</button>
        <button data-act="drop" data-pid="${p.id}">drop</button>
      </div>
      <textarea class="pedit" data-pid="${p.id}">${esc(p.data)}</textarea>
    </div>`).join('') || '<div class="hint">No held frames.</div>';
  const rules = S.rules.map(r => `
    <div class="rule">
      <input type="checkbox" data-rid="${r.id}" data-f="enabled" ${r.enabled ? 'checked' : ''}>
      <select data-rid="${r.id}" data-f="mode">
        ${['text','regex','js'].map(m => `<option ${r.mode === m ? 'selected' : ''}>${m}</option>`).join('')}
      </select>
      <input data-rid="${r.id}" data-f="find" placeholder="find" value="${esc(r.find)}">
      <input data-rid="${r.id}" data-f="replace" placeholder="replace" value="${esc(r.replace)}">
      <button data-act="rule-del" data-rid="${r.id}">×</button>
    </div>
    <div class="row" style="margin:-2px 0 6px 24px">
      <input data-rid="${r.id}" data-f="socket" placeholder="socket url filter (*)" value="${esc(r.socket)}" style="width:100%">
    </div>`).join('') || '<div class="hint">No rules.</div>';
  return `<div class="tabbody">
    <div class="row"><b>Hold outgoing</b>
      <label><input type="checkbox" id="bp2" ${S.breakpoints ? 'checked' : ''}> enabled</label></div>
    <div class="hint">Frames queue here; edit then send, or drop. Rules run before the hold.</div>
    ${paused}
    <hr style="border:0;border-top:1px solid #30363d;margin:4px 0">
    <div class="row"><b>Rewrite rules (outgoing)</b><button data-act="rule-add">+ rule</button></div>
    <div class="hint">text: literal split/join · regex: JS RegExp · js: body of fn(data, frame, rec) → string</div>
    ${rules}</div>`;
}

function tabCalc() {
  return `<div class="tabbody">
    <div class="hint">vars: frames · last · lastIn · lastOut · sock · send(x) · data · S</div>
    <textarea id="expr" style="min-height:110px">frames.filter(f =&gt; f.dir === 'in').length</textarea>
    <div class="row"><button data-act="calc-run">run (Ctrl+Enter)</button>
      <span class="hint">uses new Function — blocked under strict CSP</span></div>
    <pre id="calcout">—</pre></div>`;
}

function tabLog() {
  return `<div class="tabbody">
    <div class="row">
      <input id="filter" placeholder="filter" value="${esc(S.filter)}" style="flex:1">
      <button data-act="clear">clear</button><button data-act="export">export</button>
    </div>
    <div id="frlist" style="flex:1;overflow:auto"></div></div>`;
}

function renderFrames() {
  const el = body.querySelector('#frlist'); if (!el) return;
  const rec = S.selected;
  if (!rec) { el.innerHTML = '<div class="hint">No socket selected.</div>'; return; }
  const f = S.filter.toLowerCase();
  const list = rec.frames.filter(x => !f || x.text.toLowerCase().includes(f) || x.dir.includes(f));
  el.innerHTML = list.slice(-400).map(x => `
    <div class="fr">
      <span class="t">${fmtTime(x.t)}</span>
      <span class="badge ${x.dir}">${x.dir}</span>
      <span class="x">${esc(x.text.length > 600 ? x.text.slice(0, 600) + '…' : x.text)}</span>
      <button data-act="resend" data-fid="${x.id}" title="load in composer">↻</button>
      <button data-act="copy" data-fid="${x.id}" title="copy">⧉</button>
    </div>`).join('') || '<div class="hint">No frames.</div>';
}

/* ---------------- actions ---------------- */
const findFrame = id => { for (const s of S.sockets) { const f = s.frames.find(x => x.id == id); if (f) return f; } };

function convertPayload(s, mode) {
  if (mode === 'json') { JSON.parse(s); return s; }
  if (mode === 'b64') return b64ToAb(s);
  if (mode === 'hex') return hexToAb(s);
  return s;
}
async function sendComposer(recs) {
  const msg = $('#sendmsg');
  const mode = $('#enc')?.value || 'text';
  const raw = $('#payload')?.value ?? S.draft;
  const batch = $('#batch')?.checked;
  const delay = +(($('#delay')?.value) || 0);
  const targets = recs.filter(r => r && r.state === 'open');
  if (!targets.length) { if (msg) msg.textContent = 'no open socket'; return; }
  const parts = batch ? raw.split('\n').filter(l => l.trim()) : [raw];
  let n = 0;
  for (const p of parts) {
    let payload;
    try { payload = convertPayload(p, mode); }
    catch (e) { if (msg) msg.textContent = 'convert error: ' + e.message; return; }
    for (const r of targets) { r.ws.send(payload); n++; }
    if (delay && parts.length > 1) await new Promise(r => setTimeout(r, delay));
  }
  if (msg) msg.textContent = `sent ${n} frame(s) → ${targets.length} socket(s)`;
}
function runCalc() {
  const expr = $('#expr')?.value?.trim(); if (!expr) return;
  const rec = S.selected, frames = rec ? rec.frames : [];
  const last = frames[frames.length - 1];
  const lastIn = [...frames].reverse().find(f => f.dir === 'in');
  const lastOut = [...frames].reverse().find(f => f.dir === 'out');
  const sock = rec?.ws;
  const send = d => { if (!sock) throw new Error('no socket'); sock.send(typeof d === 'string' ? d : JSON.stringify(d)); return d; };
  const src = /(^|\n)\s*return\b/.test(expr) ? expr : 'return (' + expr + '\n);';
  const out = $('#calcout');
  try {
    const r = new Function('frames','last','lastIn','lastOut','sock','send','data','S', src)
      (frames, last, lastIn, lastOut, sock, send, last?.data, S);
    out.textContent = r === undefined ? 'undefined' : typeof r === 'string' ? r : JSON.stringify(r, null, 2);
  } catch (e) { out.textContent = 'Error: ' + e.message; }
}
function exportFrames() {
  if (!S.selected) return;
  const blob = new Blob([JSON.stringify(S.selected.frames.map(f => ({ dir: f.dir, t: f.t, size: f.size, text: f.text })), null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = 'ws-frames.json';
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
function copyText(t) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(t).catch(fb);
  fb();
  function fb() { const ta = document.createElement('textarea'); ta.value = t;
    document.body.appendChild(ta); ta.select(); document.execCommand('copy'); ta.remove(); }
}

function act(name, d) {
  const rec = S.selected;
  switch (name) {
    case 'open': {
      const url = $('#newurl').value.trim(); if (!url) return;
      const proto = $('#newproto').value.trim();
      try { const ws = proto ? new WS(url, proto.split(',').map(s => s.trim())) : new WS(url);
        S.selected = ws.__rec; schedule(true); }
      catch (e) { alert('open failed: ' + e.message); }
      break; }
    case 'use': S.selected = S.sockets.find(s => s.id == d.id); schedule(true); break;
    case 'close': { const r = S.sockets.find(s => s.id == d.id); try { r?.ws.close(); } catch (e) {} schedule(true); break; }
    case 'send': sendComposer([rec]); break;
    case 'sendall': sendComposer(S.sockets.filter(s => s.state === 'open')); break;
    case 'release': {
      const p = S.paused.find(x => x.id == d.pid); if (!p) return;
      const ta = body.querySelector(`.pedit[data-pid="${p.id}"]`);
      const val = ta ? ta.value : p.data;
      if (p.rec.state === 'open') { logFrame(p.rec, 'out', val); nativeSend.call(p.rec.ws, val); }
      S.paused = S.paused.filter(x => x !== p); schedule(true); break; }
    case 'drop': S.paused = S.paused.filter(x => x.id != d.pid); schedule(true); break;
    case 'rule-add': S.rules.push({ id: uid++, enabled: true, dir: 'out', mode: 'text',
        find: '', replace: '', socket: '*', flags: 'g' }); schedule(true); break;
    case 'rule-del': S.rules = S.rules.filter(r => r.id != d.rid); schedule(true); break;
    case 'clear': if (rec) rec.frames.length = 0; schedule(true); break;
    case 'export': exportFrames(); break;
    case 'calc-run': runCalc(); break;
    case 'copy': { const f = findFrame(d.fid); if (f) copyText(f.text); break; }
    case 'resend': { const f = findFrame(d.fid);
      if (f) { S.draft = typeof f.raw === 'string' ? f.raw : f.text; S.tab = 'send'; schedule(true); }
      break; }
  }
}

/* ---------------- events ---------------- */
body.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (b) act(b.dataset.act, b.dataset);
});
const onEdit = e => {
  const t = e.target;
  if (t.id === 'bp2') { S.breakpoints = t.checked; paint(); return; }
  if (t.dataset.rid && t.dataset.f) {
    const r = S.rules.find(x => x.id == t.dataset.rid);
    if (r) r[t.dataset.f] = t.type === 'checkbox' ? t.checked : t.value;
    return;
  }
  if (t.id === 'payload') { S.draft = t.value; return; }
  if (t.id === 'filter') { S.filter = t.value; renderFrames(); return; }
  if (t.classList.contains('pedit')) {
    const p = S.paused.find(x => x.id == t.dataset.pid); if (p) p.data = t.value;
  }
};
body.addEventListener('input', onEdit);
body.addEventListener('change', onEdit);
body.addEventListener('keydown', e => {
  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && e.target.id === 'expr') { e.preventDefault(); runCalc(); }
});
root.querySelector('.tabs').addEventListener('click', e => {
  const b = e.target.closest('button[data-tab]'); if (!b) return;
  S.tab = b.dataset.tab; schedule(true);
});
$('#socksel').addEventListener('change', e => {
  S.selected = S.sockets.find(s => s.id == e.target.value) || null; schedule(true);
});
$('#bp').addEventListener('change', e => { S.breakpoints = e.target.checked; schedule(true); });
$('#min').addEventListener('click', () => { panel.hidden = true; });
$('#fab').addEventListener('click', () => { panel.hidden = false; });
addEventListener('keydown', e => {
  if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'e') { e.preventDefault(); panel.hidden = !panel.hidden; }
});

window.__wsdt = { S, toggle: () => { panel.hidden = !panel.hidden; }, show: () => { panel.hidden = false; } };
paint();
})();
