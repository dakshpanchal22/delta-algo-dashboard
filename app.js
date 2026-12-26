"use strict";
/* Delta algo journal — thin shell. All statistics come from the Rust core (core.wasm). */
const SNAPSHOT = new URLSearchParams(location.search).get('src') || 'state.json';
const WASM_URL = new URLSearchParams(location.search).get('core') || 'core.wasm';
const STALE_HOURS = 26;
const REFRESH_MS = 60000;
const NOTES_KEY = 'delta_journal_notes_v1';
const IST_MS = 19800000;
const MODEL = {
    oosSharpe: 0.47, oosCagr: 2.7, oosDd: -8.4,
    sevenSharpe: 0.61, sevenCagr: 3.5, volTarget: 5,
    source: 'backtest 2023–2026 out of sample, 8-coin universe, whole contracts',
};
/* ------------------------------------------------------------------ format */
const nf2 = new Intl.NumberFormat('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const nf0 = new Intl.NumberFormat('en-IN', { maximumFractionDigits: 0 });
function money(v, cur = '₹', d = 2) {
    if (v == null || !isFinite(v))
        return '—';
    const s = d === 0 ? nf0.format(Math.abs(v)) : nf2.format(Math.abs(v));
    return (v < 0 ? '−' : '') + cur + s;
}
const inr = (v, d = 2) => money(v, '₹', d);
const usd = (v) => money(v, '$', 2);
const pct = (v, d = 2) => {
    if (v == null || !isFinite(v))
        return '—';
    if (Math.abs(v) < 0.5 * Math.pow(10, -d))
        return (0).toFixed(d) + '%';
    return (v < 0 ? '−' : '+') + Math.abs(v).toFixed(d) + '%';
};
const num = (v, d = 2) => v == null || !isFinite(v) ? '—' : (v < 0 ? '−' : '') + Math.abs(v).toFixed(d);
const cls = (v) => (v == null || !isFinite(v) ? 'muted' : v > 0 ? 'up' : v < 0 ? 'down' : 'muted');
const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function istDate(iso, withTime = true) {
    if (!iso)
        return '—';
    const d = iso instanceof Date ? iso : new Date(iso);
    if (isNaN(d.getTime()))
        return esc(iso);
    const o = withTime
        ? { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false }
        : { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short', year: 'numeric' };
    return d.toLocaleString('en-IN', o);
}
function ago(ms) {
    if (!isFinite(ms) || ms < 0)
        return 'just now';
    const m = Math.floor(ms / 60000);
    if (m < 1)
        return 'just now';
    if (m < 60)
        return m + 'm ago';
    const h = Math.floor(m / 60);
    if (h < 24)
        return h + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '') + ' ago';
    const d = Math.floor(h / 24);
    return d + 'd' + (h % 24 ? ' ' + (h % 24) + 'h' : '') + ' ago';
}
const dayKeyOf = (t) => new Date(t + IST_MS).toISOString().slice(0, 10);
const fin = (v) => v != null && isFinite(Number(v));
const numOf = (v, d = 0) => (v == null || !isFinite(Number(v)) ? d : Number(v));
function parseTime(v) {
    if (v == null)
        return NaN;
    if (typeof v === 'number')
        return v < 1e12 ? v * 1000 : v;
    const t = Date.parse(v);
    return isNaN(t) ? NaN : t;
}
let core = null;
let wasmBytes = 0;
async function loadCore() {
    const res = await fetch(WASM_URL);
    const buf = await res.arrayBuffer();
    wasmBytes = buf.byteLength;
    const { instance } = await WebAssembly.instantiate(buf, {});
    return instance.exports;
}
class Writer {
    constructor() {
        this.parts = [];
    }
    u32(v) {
        const b = new Uint8Array(4);
        new DataView(b.buffer).setUint32(0, v >>> 0, true);
        for (const x of b)
            this.parts.push(x);
    }
    f64(v) {
        const b = new Uint8Array(8);
        new DataView(b.buffer).setFloat64(0, isFinite(v) ? v : NaN, true);
        for (const x of b)
            this.parts.push(x);
    }
    bytes(b) { for (const x of b)
        this.parts.push(x); }
    done() { return new Uint8Array(this.parts); }
}
function callCore(fn, input) {
    const c = core;
    const ptr = c.alloc(input.length);
    new Uint8Array(c.memory.buffer, ptr, input.length).set(input);
    const outLen = c[fn](ptr, input.length);
    const json = new TextDecoder().decode(new Uint8Array(c.memory.buffer, c.out_ptr(), outLen));
    c.dealloc(ptr, input.length);
    return json;
}
let snap = null;
let lastGood = null;
let statBookId = '';
let snapSrc = '';
let notes = {};
function loadNotes() {
    try {
        notes = JSON.parse(localStorage.getItem(NOTES_KEY) || '{}') || {};
    }
    catch {
        notes = {};
    }
    if (!snap)
        return;
    snap.books.forEach((b) => b.trades.forEach((t) => {
        const n = notes[t.id];
        if (n) {
            t.note = n.note || '';
            t.tags = Array.isArray(n.tags) ? n.tags : [];
        }
    }));
}
function saveNote(id, note, tags) {
    notes[id] = { note, tags, updated: Date.now() };
    try {
        localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
    }
    catch {
        toast('Could not save: this browser refused local storage.');
    }
    if (snap)
        snap.books.forEach((b) => {
            const t = b.trades.find((x) => x.id === id);
            if (t) {
                t.note = note;
                t.tags = tags;
            }
        });
}
/* ------------------------------------------------------------------ ui bits */
function toast(msg) {
    const d = document.createElement('div');
    d.textContent = msg;
    d.style.cssText = 'position:fixed;left:50%;transform:translateX(-50%);bottom:24px;background:#182231;border:1px solid #2b3746;color:#e6edf3;padding:10px 14px;border-radius:9px;font-size:12.5px;z-index:99';
    document.body.appendChild(d);
    setTimeout(() => d.remove(), 2600);
}
function setChip(kind, text) {
    document.getElementById('statusChip').className = 'chip ' + kind;
    document.getElementById('statusText').textContent = text;
}
function banner(kind, tag, html) {
    const d = document.createElement('div');
    d.className = 'banner ' + kind;
    d.innerHTML = (tag ? '<span class="tag">' + esc(tag) + '</span>' : '') + html;
    document.getElementById('banners').appendChild(d);
}
function download(name, mime, body) {
    const blob = new Blob([body], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 800);
}
/* ------------------------------------------------------------------ normalise */
function normalise(raw) {
    const fx = Number(raw.fx || (raw.equity && raw.equity.fx) || 92.95);
    const rawBooks = Array.isArray(raw.books) ? raw.books
        : Array.isArray(raw.shadow) ? [raw.shadow] : [];
    const books = rawBooks.map((rb, bi) => {
        const id = String(rb.id || (bi === 0 ? 'A' : 'B'));
        const rawTrades = Array.isArray(rb.trades) ? rb.trades
            : (Array.isArray(raw.trades) ? raw.trades.filter((t) => (t.book || 'A') === id) : []);
        const trades = rawTrades.map((t, i) => {
            const tEntry = parseTime(t.entry_time ?? t.opened_at);
            const tExit = parseTime(t.exit_time ?? t.closed_at);
            return {
                id: String(t.id || id + 'T' + (i + 1)),
                book: id,
                coin: String(t.coin || '?'),
                side: String(t.side || '').toLowerCase() === 'short' ? -1 : 1,
                lots: numOf(t.lots),
                tEntry, tExit,
                entry: numOf(t.entry_price),
                exit: numOf(t.exit_price),
                fees: numOf(t.fees_usd ?? t.fees) * fx,
                funding: numOf(t.funding_usd ?? t.funding) * fx,
                pnl: numOf(t.realised_usd ?? t.realised ?? t.pnl) * fx,
                hold: numOf(t.holding_hours, (tExit - tEntry) / 3.6e6),
                openedCycle: String(t.opened_cycle || ''),
                closedCycle: String(t.closed_cycle || ''),
                tags: [], note: '',
            };
        }).filter((t) => isFinite(t.tExit));
        const series = (Array.isArray(rb.equity_series) ? rb.equity_series : []).map((p) => ({
            t: parseTime(p.t), inr: Number(p.inr), err: p.error ? 1 : 0, error: p.error ? String(p.error) : undefined,
        })).filter((p) => isFinite(p.t) && isFinite(p.inr)).sort((a, b) => a.t - b.t);
        const equityInr = rb.equity_inr != null ? Number(rb.equity_inr)
            : rb.equity_usd != null ? Number(rb.equity_usd) * fx
                : series.length ? series[series.length - 1].inr : Number(rb.capital_inr || 0);
        return {
            id,
            label: String(rb.label || ('Book ' + id)),
            longOnly: !!rb.long_only,
            capitalInr: Number(rb.capital_inr || 0),
            equityInr,
            equityUsd: rb.equity_usd != null ? Number(rb.equity_usd) : equityInr / fx,
            startedAt: parseTime(rb.started_at),
            positions: Array.isArray(rb.positions) ? rb.positions : [],
            equitySeries: series,
            trades,
            stats: null,
        };
    });
    const equityInr = books.reduce((a, b) => a + (isFinite(b.equityInr) ? b.equityInr : 0), 0);
    const capitalInr = books.reduce((a, b) => a + (isFinite(b.capitalInr) ? b.capitalInr : 0), 0) || Number(raw.capital_inr || 0);
    return {
        raw, fx, books, equityInr, capitalInr,
        asOf: parseTime(raw.as_of) || Date.now(),
        cycle: raw.cycle || {},
        errors: [].concat(Array.isArray((raw.cycle || {}).errors) ? (raw.cycle || {}).errors.map((e) => (typeof e === 'string' ? { what: e } : e)) : [], Array.isArray(raw.errors) ? raw.errors : []),
        window: raw.window || {},
        bench: [],
        sample: !!raw.fixture,
        dryRun: !!raw.dry_run,
        venue: String(raw.venue || 'demo.delta.exchange'),
    };
}
/* ------------------------------------------------------------------ core calls */
function packBook(b) {
    const coins = [];
    const coinIds = b.trades.map((t) => {
        let i = coins.indexOf(t.coin);
        if (i < 0) {
            coins.push(t.coin);
            i = coins.length - 1;
        }
        return i;
    });
    const labels = new TextEncoder().encode(coins.join('\n'));
    const w = new Writer();
    w.u32(labels.length);
    w.bytes(labels);
    w.u32(b.trades.length);
    w.u32(b.equitySeries.length);
    w.u32(snap.bench.length);
    w.f64(b.capitalInr || 10000);
    w.f64(MODEL.oosSharpe);
    w.f64(MODEL.oosCagr / 100);
    w.f64(MODEL.oosDd);
    b.trades.forEach((t, i) => {
        w.f64(t.tEntry);
        w.f64(t.tExit);
        w.f64(t.pnl);
        w.f64(t.fees);
        w.f64(t.funding);
        w.f64(Math.abs(t.lots * t.entry) * snap.fx);
        w.f64(t.hold);
        w.f64(t.side);
        w.f64(coinIds[i]);
    });
    b.equitySeries.forEach((p) => { w.f64(p.t); w.f64(p.inr); w.f64(p.err); });
    snap.bench.forEach((p) => { w.f64(p.t); w.f64(p.px); });
    return w.done();
}
function packCsv(b) {
    const coins = [];
    const labels = new TextEncoder().encode('');
    const w = new Writer();
    // labels first (built lazily below)
    const ids = b.trades.map((t) => {
        let i = coins.indexOf(t.coin);
        if (i < 0) {
            coins.push(t.coin);
            i = coins.length - 1;
        }
        return i;
    });
    const lab = new TextEncoder().encode(coins.join('\n'));
    w.u32(lab.length);
    w.bytes(lab);
    w.u32(b.trades.length);
    b.trades.forEach((t, i) => {
        w.f64(i + 1);
        w.f64(ids[i]);
        w.f64(t.side);
        w.f64(t.lots);
        w.f64(t.tEntry);
        w.f64(t.entry);
        w.f64(t.tExit);
        w.f64(t.exit);
        w.f64(t.fees);
        w.f64(t.funding);
        w.f64(t.pnl);
        w.f64(t.hold);
        w.f64(parseInt(String(t.openedCycle).replace(/\D/g, '') || '0', 10));
        w.f64(parseInt(String(t.closedCycle).replace(/\D/g, '') || '0', 10));
    });
    void labels;
    return w.done();
}
function computeBooks(s) {
    s.books.forEach((b) => {
        try {
            b.stats = JSON.parse(callCore('compute', packBook(b)));
        }
        catch (e) {
            b.stats = null;
        }
    });
}
/* ------------------------------------------------------------------ bench */
async function ensureBench() {
    const s = snap;
    if (!s)
        return;
    if (s.bench.length)
        return;
    const raw = s.raw.benchmarks;
    if (raw && Array.isArray(raw.btc) && raw.btc.length > 1) {
        s.bench = raw.btc.map((p) => ({ t: parseTime(p.t), px: Number(p.px) })).filter((p) => isFinite(p.t) && isFinite(p.px));
        return;
    }
    const starts = s.books.map((b) => b.startedAt).filter((t) => isFinite(t));
    const from = starts.length ? Math.min(...starts) : s.asOf - 90 * 86400000;
    const start = Math.floor(from / 1000) - 86400;
    const end = Math.floor(Date.now() / 1000);
    try {
        const url = 'https://api.india.delta.exchange/v2/history/candles?resolution=1d&symbol=BTCUSD&start=' + start + '&end=' + end;
        const res = await fetch(url);
        const j = await res.json();
        const rows = (j && j.result) || [];
        s.bench = rows.map((r) => ({ t: Number(r.time) * 1000, px: Number(r.close) })).filter((p) => isFinite(p.t) && isFinite(p.px)).sort((a, b) => a.t - b.t);
        if (s.bench.length)
            computeBooks(s);
    }
    catch {
        s.bench = [];
    }
}
/* ------------------------------------------------------------------ boot */
async function boot() {
    try {
        core = await loadCore();
    }
    catch {
        document.getElementById('banners').innerHTML =
            '<div class="banner broken"><b>The calculation core did not load.</b> The page needs core.wasm beside it; without it nothing here can be computed, so no numbers are shown rather than wrong ones.</div>';
        return;
    }
    await load();
    setInterval(load, REFRESH_MS);
    document.getElementById('tabs').addEventListener('click', (e) => {
        const b = e.target.closest('.tab');
        if (b)
            showTab(b.dataset.tab);
    });
    wireControls();
    const want = new URLSearchParams(location.search).get('tab');
    if (want)
        showTab(want);
}
function showTab(name) {
    document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('on', t.dataset.tab === name));
    document.querySelectorAll('.view').forEach((v) => v.classList.toggle('hide', v.id !== 'view-' + name));
    if (name === 'calendar')
        renderCalendar();
    if (name === 'report')
        renderReport();
    if (name === 'model')
        renderModel();
    window.scrollTo({ top: 0 });
}
async function fetchSnap() {
    const override = new URLSearchParams(location.search).get('src');
    const list = override ? [override] : ['data/state.json', 'state.json'];
    let lastErr = new Error('no snapshot found');
    for (const src of list) {
        try {
            const res = await fetch(src + (src.includes('?') ? '&' : '?') + 't=' + Date.now(), { cache: 'no-store' });
            if (!res.ok)
                throw new Error('HTTP ' + res.status + ' on ' + src);
            const raw = await res.json();
            if (!raw || !raw.as_of)
                throw new Error(src + ' has no as_of');
            snapSrc = src;
            return { raw, src };
        }
        catch (e) {
            lastErr = e;
        }
    }
    throw lastErr;
}
async function load() {
    let raw;
    try {
        raw = (await fetchSnap()).raw;
    }
    catch (e) {
        document.getElementById('banners').innerHTML = '';
        setChip('broken', 'broken');
        banner('broken', 'broken', '<b>The snapshot did not load.</b> The bot publishes it at data/state.json and the page also accepts state.json; neither could be read (' + esc(e.message) +
            '). This is not a late cycle: the data itself failed. Anything below is the last snapshot that did load, not today.');
        if (lastGood)
            renderAll(lastGood);
        return;
    }
    const s = normalise(raw);
    lastGood = s;
    snap = s;
    loadNotes();
    document.getElementById('banners').innerHTML = '';
    const ageMs = Date.now() - s.asOf;
    const ageH = ageMs / 3.6e6;
    if (s.sample) {
        setChip('sample', 'sample');
        banner('sample', 'sample, not a cycle', '<b>This is a layout sample, not a trading record.</b> The first live cycle is Monday 28 December, 13:35 IST. ' +
            'Prices are live Delta marks; the trades, positions and the failed cycle below are placeholders so every panel can be seen working. ' +
            'The first real snapshot replaces all of it.');
    }
    else if (ageH >= STALE_HOURS) {
        setChip('stale', 'stale');
        banner('stale', 'stale', '<b>The cycle did not run.</b> The last snapshot is from ' + istDate(new Date(s.asOf)) + ' (' + ago(ageMs) + '). ' +
            'A cycle is due every day, so one has been missed. What follows is where the account stood then, not now.');
    }
    else {
        setChip('fresh', 'fresh · ' + ago(ageMs));
    }
    if (!statBookId && s.books.length)
        statBookId = s.books[0].id;
    renderAll(s);
    await ensureBench();
    renderAll(s);
}
"use strict";
/* ------------------------------------------------------------------ render: shell */
function renderAll(s) {
    computeBooks(s);
    renderOverview(s);
    renderTrades(s);
    renderStats(s);
    if (!document.getElementById('view-calendar').classList.contains('hide'))
        renderCalendar();
    if (!document.getElementById('view-report').classList.contains('hide'))
        renderReport();
    if (!document.getElementById('view-model').classList.contains('hide'))
        renderModel();
    document.getElementById('provLine').textContent =
        'snapshot as_of ' + s.raw.as_of + ' · ' + s.venue + ' · ' + s.books.length + ' books · ' +
            (s.raw.schema_version ? 'schema v' + s.raw.schema_version : 'schema') + ' · core ' + (wasmBytes / 1024).toFixed(0) +
            ' KB wasm · rendered ' + new Date().toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';
}
/* ------------------------------------------------------------------ overview */
const BOOK_COLORS = ['#2ee6a8', '#5aa9ff', '#b98cff', '#ffb02e'];
function renderOverview(s) {
    const total = s.books.reduce((a, b) => a + b.equityInr, 0);
    document.getElementById('equityBig').textContent = inr(total);
    const bits = [];
    if (s.capitalInr)
        bits.push('<span>on ' + inr(s.capitalInr, 0) + ' of capital</span>');
    const ret = s.capitalInr ? (total / s.capitalInr - 1) * 100 : null;
    if (ret != null)
        bits.push('<span><b class="' + cls(ret) + '">' + pct(ret) + '</b> since start</span>');
    bits.push('<span>' + s.books.length + ' books</span>');
    bits.push('<span>snapshot ' + istDate(new Date(s.asOf)) + '</span>');
    document.getElementById('equitySub').innerHTML = bits.join('');
    document.getElementById('venueLine').textContent = s.venue + ' · ' + s.books.length + ' books · read only';
    const openPnl = s.books.reduce((a, b) => a + b.positions.reduce((x, p) => x + numOf(p.upnl_usd) * s.fx, 0), 0);
    const realised = s.books.reduce((a, b) => a + (b.stats && b.stats.trades ? b.stats.trades.net : 0), 0);
    const nTrades = s.books.reduce((a, b) => a + b.trades.length, 0);
    const next = s.raw.next_cycle_at ? istDate(s.raw.next_cycle_at) : nextMonday();
    const kpis = [
        ['Open P&L', inr(openPnl), cls(openPnl), s.books.reduce((a, b) => a + b.positions.length, 0) + ' positions'],
        ['Realised', inr(realised), cls(realised), nTrades + ' closed trades'],
        ['Best book', bestBookLabel(s), '', 'by return since start'],
        ['Next cycle', next, '', 'published by the bot'],
    ];
    document.getElementById('kpis').innerHTML = kpis.map(([l, v, c, n]) => '<div class="kpi"><div class="lbl">' + esc(l) + '</div><div class="val ' + c + '">' + esc(v) + '</div><div class="note">' + esc(n) + '</div></div>').join('');
    renderCompare(s);
    renderBookCards(s);
    renderVsModel(s);
    renderCycle(s);
    renderProblems(s);
}
function bookReturn(b) {
    if (!b.capitalInr)
        return null;
    return (b.equityInr / b.capitalInr - 1) * 100;
}
function bestBookLabel(s) {
    const ranked = s.books.slice().sort((a, b) => (bookReturn(b) || -1e9) - (bookReturn(a) || -1e9));
    if (!ranked.length)
        return '—';
    const r = bookReturn(ranked[0]);
    return ranked[0].id + (r == null ? '' : ' ' + pct(r));
}
function nextMonday() {
    const now = new Date();
    const ist = new Date(now.toLocaleString('en-US', { timeZone: 'Asia/Kolkata' }));
    const d = new Date(ist);
    let add = (1 - d.getDay() + 7) % 7;
    if (add === 0 && (d.getHours() > 13 || (d.getHours() === 13 && d.getMinutes() >= 35)))
        add = 7;
    d.setDate(d.getDate() + add);
    d.setHours(13, 35, 0, 0);
    return d.toLocaleString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
}
function renderCompare(s) {
    const chartEl = document.getElementById('cmpChart');
    const tableEl = document.getElementById('cmpTable');
    const series = [];
    s.books.forEach((b, i) => {
        if (b.equitySeries.length >= 2) {
            const base = b.capitalInr || b.equitySeries[0].inr;
            series.push({ label: b.id, color: BOOK_COLORS[i % BOOK_COLORS.length], pts: b.equitySeries.map((p) => ({ t: p.t, v: (p.inr / base) * 100 })) });
        }
    });
    if (s.bench.length >= 2) {
        const base = s.bench[0].px;
        series.push({ label: 'BTC', color: '#5a6473', pts: s.bench.map((p) => ({ t: p.t, v: (p.px / base) * 100 })), dash: true });
    }
    document.getElementById('cmpHint').textContent = series.length
        ? 'all from 100 at the start · ' + (s.bench.length ? 'BTC dashed' : 'no benchmark loaded')
        : 'no equity series yet';
    if (series.length) {
        chartEl.innerHTML = multiChart(series, 100);
        chartEl.innerHTML += '<div class="legend2" style="padding:8px 0 0">' + series.map((x) => '<span><i style="background:' + x.color + ';' + (x.dash ? 'opacity:.8' : '') + '"></i>' + esc(x.label) + '</span>').join('') + '</div>';
    }
    else {
        chartEl.innerHTML = '<div class="empty"><b>No curves yet.</b> The bot writes an equity point per book per cycle.</div>';
    }
    const rows = s.books.map((b, i) => {
        const st = b.stats;
        const t = st && st.trades;
        return '<tr>' +
            '<td><span class="bookmark" style="background:' + BOOK_COLORS[i % BOOK_COLORS.length] + '"></span> <b>' + esc(b.id) + '</b> <span class="dim">' + esc(b.label.replace(/^Book\s*[A-Z]\s*·?\s*/i, '')) + '</span></td>' +
            '<td class="n">' + inr(b.equityInr, 0) + '</td>' +
            '<td class="n ' + cls(bookReturn(b)) + '">' + pct(bookReturn(b)) + '</td>' +
            '<td class="n ' + cls(st && st.equity ? st.equity.max_dd_pct : null) + '">' + pct(st && st.equity ? st.equity.max_dd_pct : null) + '</td></tr>';
    }).join('');
    tableEl.innerHTML = '<div class="scroll"><table class="cmp"><thead><tr><th>Book</th><th>Equity</th><th>Return</th><th>Max DD</th></tr></thead><tbody>' + rows + '</tbody></table></div>';
    // the gap
    const withSeries = s.books.filter((b) => b.equitySeries.length >= 2);
    let verdict = '';
    if (withSeries.length === 2) {
        const a = withSeries[0], b = withSeries[1];
        const ra = bookReturn(a), rb = bookReturn(b);
        if (ra != null && rb != null) {
            const gap = ra - rb;
            const lead = gap >= 0 ? a : b, trail = gap >= 0 ? b : a;
            verdict = '<b>' + esc(lead.id) + ' is ' + Math.abs(gap).toFixed(2) + ' pp ahead of ' + esc(trail.id) + '.</b> ' +
                'Over ' + daysBetween(a) + ' days that gap is far inside the noise: at a Sharpe near 0.5 two systems need hundreds of trades before a difference between them means anything. ' +
                'Watch whether each book does what it says — A in cash when there is no uptrend, B short when the trend is down — not which one is ahead this week.';
        }
    }
    else if (withSeries.length === 1) {
        verdict = 'Only one book has a curve so far.';
    }
    document.getElementById('cmpVerdict').innerHTML = verdict;
}
function daysBetween(b) {
    if (b.equitySeries.length < 2)
        return 0;
    return Math.round((b.equitySeries[b.equitySeries.length - 1].t - b.equitySeries[0].t) / 86400000);
}
function multiChart(series, base) {
    const W = 640, H = 170, P = 8;
    const all = series.flatMap((s) => s.pts);
    if (!all.length)
        return '';
    const main = series.filter((s) => !s.dash).flatMap((s) => s.pts);
    const xs = all.map((p) => p.t);
    let ys = (main.length ? main : all).map((p) => p.v);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    let y0 = Math.min(...ys, base), y1 = Math.max(...ys, base);
    // a book sitting in cash draws a flat line; if the books are flat, scale to the benchmark
    // so the chart still means something instead of clipping it into vertical stripes
    if (y1 - y0 < 0.6) {
        ys = all.map((p) => p.v);
        y0 = Math.min(...ys, base);
        y1 = Math.max(...ys, base);
    }
    if (y1 - y0 < 1e-9) {
        y0 -= 1;
        y1 += 1;
    }
    const pad = (y1 - y0) * 0.14;
    y0 -= pad;
    y1 += pad;
    const X = (t) => P + (x1 === x0 ? 0.5 : (t - x0) / (x1 - x0)) * (W - 2 * P);
    const Y = (v) => H - P - ((v - y0) / (y1 - y0)) * (H - 2 * P);
    const paths = series.map((s) => {
        const d = s.pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ',' + Y(p.v).toFixed(1)).join(' ');
        return '<path d="' + d + '" fill="none" stroke="' + s.color + '" stroke-width="' + (s.dash ? 1.4 : 2) + '"' +
            (s.dash ? ' stroke-dasharray="3 3"' : '') + ' stroke-linejoin="round"/>';
    }).join('');
    return '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="width:100%;height:170px;display:block;overflow:hidden">' +
        '<defs><clipPath id="cp"><rect x="0" y="0" width="' + W + '" height="' + H + '"/></clipPath></defs>' +
        '<line x1="' + P + '" x2="' + (W - P) + '" y1="' + Y(base).toFixed(1) + '" y2="' + Y(base).toFixed(1) + '" stroke="#26313f" stroke-width="1" stroke-dasharray="4 4"/>' +
        '<g clip-path="url(#cp)">' + paths + '</g></svg>';
}
function renderBookCards(s) {
    const el = document.getElementById('bookCards');
    el.innerHTML = s.books.map((b, i) => {
        const st = b.stats;
        const t = st && st.trades;
        const ret = bookReturn(b);
        const inCash = b.positions.length === 0;
        const state = inCash
            ? (b.longOnly ? '<span class="statechip cash">in cash · waiting for a trend</span>' : '<span class="statechip cash">flat · no position</span>')
            : '<span class="statechip in">' + b.positions.length + ' position' + (b.positions.length > 1 ? 's' : '') + '</span>';
        const posRows = b.positions.map((p) => {
            const up = numOf(p.upnl_usd) * s.fx;
            return '<tr><td><b>' + esc(p.coin) + '</b> <span class="side ' + (String(p.side).toLowerCase() === 'short' ? 'short' : 'long') + '">' + esc(p.side) + '</span></td>' +
                '<td class="n">' + num(p.lots, 0) + '</td><td class="n">' + num(p.entry_price, 6) + '</td>' +
                '<td class="n ' + cls(up) + '">' + inr(up) + '</td></tr>';
        }).join('');
        return '<div class="book">' +
            '<header><span class="bookmark" style="background:' + BOOK_COLORS[i % BOOK_COLORS.length] + '"></span>' +
            '<h3>' + esc(b.id) + ' · ' + esc(b.label) + '</h3><div class="spacer"></div>' + state + '</header>' +
            '<div class="body">' +
            '<div class="rows">' +
            '<div class="row"><span class="k">Equity</span><span class="v bignum">' + inr(b.equityInr) + '</span></div>' +
            '<div class="row"><span class="k">Return on ' + inr(b.capitalInr, 0) + '</span><span class="v ' + cls(ret) + '">' + pct(ret) + '</span></div>' +
            '<div class="row"><span class="k">Worst drawdown</span><span class="v ' + cls(st && st.equity ? st.equity.max_dd_pct : null) + '">' + pct(st && st.equity ? st.equity.max_dd_pct : null) + '</span></div>' +
            '<div class="row"><span class="k">Closed trades</span><span class="v">' + (t ? t.n : 0) + '</span></div>' +
            '</div>' +
            (inCash
                ? '<div class="empty" style="padding:12px 0 0"><b>' + (b.longOnly ? 'In cash, deliberately.' : 'Flat.') + '</b> ' +
                    (b.longOnly
                        ? 'This book only ever goes long, so when the trend is down it holds nothing and waits. A flat line here is the system working, not a system that stopped.'
                        : 'No position is open in this book right now.') + '</div>'
                : '<div class="scroll" style="margin-top:10px"><table><thead><tr><th>Coin</th><th>Lots</th><th>Entry</th><th>Open</th></tr></thead><tbody>' + posRows + '</tbody></table></div>') +
            '</div></div>';
    }).join('');
}
function renderVsModel(s) {
    document.getElementById('vsHint').textContent = MODEL.source;
    const rows = s.books.map((b) => {
        const ev = b.stats && b.stats.evidence;
        const eq = b.stats && b.stats.equity;
        if (!ev)
            return '';
        const live = eq ? eq.total_pct : null;
        const diff = live != null ? live - ev.model_pct : null;
        return '<tr><td><b>' + esc(b.id) + '</b> <span class="dim">' + esc(b.label.replace(/^Book\s*[A-Z]\s*·?\s*/i, '')) + '</span></td>' +
            '<td class="n">' + Math.round(ev.days) + 'd</td>' +
            '<td class="n ' + cls(live) + '">' + pct(live) + '</td>' +
            '<td class="n muted">' + pct(ev.model_pct) + '</td>' +
            '<td class="n ' + cls(diff) + '">' + (diff == null ? '—' : (diff >= 0 ? '+' : '−') + Math.abs(diff).toFixed(2) + ' pp') + '</td>' +
            '<td class="n ' + cls(eq ? eq.max_dd_pct : null) + '">' + pct(eq ? eq.max_dd_pct : null) + '</td>' +
            '<td class="n muted">' + Math.round(ev.days) + ' / ' + nf0.format(ev.need_days) + '</td></tr>';
    }).join('');
    document.getElementById('vsBody').innerHTML =
        '<div class="scroll"><table><thead><tr><th>Book</th><th>Live for</th><th>Live return</th><th>Model</th><th>Difference</th><th>Max DD</th><th>Evidence</th></tr></thead><tbody>' + rows + '</tbody></table></div>' +
            '<div class="body"><div class="verdict" style="margin-top:0"><b>A month is not evidence, in either book.</b> At a Sharpe near 0.5 each book needs about four thousand trading days before its record can be told from luck. What these columns can do is catch a break: a book whose drawdown runs past the model\'s worst, or one whose tracking difference keeps falling while the other does not.</div></div>';
}
function renderCycle(s) {
    const c = s.cycle || {};
    const el = document.getElementById('cycBody');
    const exec = Array.isArray(c.executed) ? c.executed : [];
    const ok = !(Array.isArray(c.errors) && c.errors.length);
    document.getElementById('cycHint').innerHTML = (s.dryRun ? 'dry run · ' : '') + (ok ? '<span class="up">completed</span>' : '<span class="down">with errors</span>');
    let html = '<div class="body"><div class="rows">' +
        '<div class="row"><span class="k">Ran</span><span class="v">' + istDate(c.ran_at || s.raw.as_of) + '</span></div>' +
        '<div class="row"><span class="k">Next cycle</span><span class="v">' + esc(s.raw.next_cycle_at ? istDate(s.raw.next_cycle_at) : nextMonday()) + '</span></div>' +
        '</div></div>';
    if (exec.length) {
        html += '<div class="scroll"><table><thead><tr><th>Book</th><th>Coin</th><th>Side</th><th>Lots</th><th>Price</th><th>Notional</th><th>Fee</th></tr></thead><tbody>' +
            exec.map((o) => '<tr><td class="dim">' + esc(o.book || '') + '</td><td><b>' + esc(o.coin) + '</b></td>' +
                '<td><span class="side ' + esc(o.side) + '">' + esc(o.side) + '</span></td>' +
                '<td class="n">' + num(o.lots, 0) + '</td><td class="n">' + num(o.price != null ? o.price : o.fill_price, 6) + '</td>' +
                '<td class="n">' + inr(numOf(o.notional_usd) * s.fx, 0) + '</td>' +
                '<td class="n muted">' + (o.fee != null ? usd(o.fee) : esc(o.status || 'planned')) + '</td></tr>').join('') +
            '</tbody></table></div>';
    }
    else {
        html += '<div class="empty"><b>No orders in the last cycle.</b> Both books were already where their plans wanted them.</div>';
    }
    el.innerHTML = html;
}
function renderProblems(s) {
    const el = document.getElementById('probBody');
    document.getElementById('probHint').textContent = s.errors.length ? s.errors.length + ' issue' + (s.errors.length > 1 ? 's' : '') : '';
    if (!s.errors.length) {
        el.innerHTML = '<div class="empty"><b>Nothing has failed.</b> No failed order, no venue error and no missed cycle in this snapshot.</div>';
        return;
    }
    el.innerHTML = s.errors.map((e) => {
        const when = e.at || e.t || s.raw.as_of;
        const what = e.what || e.error || e.detail || e.message || 'error';
        return '<div class="err"><div class="when">' + esc(istDate(when)) + '</div><div class="what">' +
            (e.book ? '<span class="dim">' + esc(e.book) + ' · </span>' : '') + esc(what) +
            (e.detail ? '<small>' + esc(e.detail) + '</small>' : '') + '</div></div>';
    }).join('');
}
"use strict";
/* ------------------------------------------------------------------ trades */
let filters = { book: '', coin: '', side: '', result: '', tag: '', from: '', to: '' };
function allTrades(s) {
    return s.books.flatMap((b) => b.trades);
}
function visibleTrades(s) {
    return allTrades(s).filter((t) => {
        if (filters.book && t.book !== filters.book)
            return false;
        if (filters.coin && !t.coin.toLowerCase().includes(filters.coin.toLowerCase()))
            return false;
        if (filters.side && (filters.side === 'long' ? t.side < 0 : t.side > 0))
            return false;
        if (filters.result === 'win' && !(t.pnl > 0))
            return false;
        if (filters.result === 'loss' && !(t.pnl < 0))
            return false;
        if (filters.tag && !t.tags.some((x) => x.toLowerCase().includes(filters.tag.toLowerCase())))
            return false;
        if (filters.from && t.tExit < Date.parse(filters.from + 'T00:00:00+05:30'))
            return false;
        if (filters.to && t.tExit > Date.parse(filters.to + 'T23:59:59+05:30'))
            return false;
        return true;
    }).sort((a, b) => b.tExit - a.tExit);
}
function renderTrades(s) {
    const el = document.getElementById('tradesBody');
    const hint = document.getElementById('tradesHint');
    const seg = document.getElementById('fBook');
    const wanted = ['', ...s.books.map((b) => b.id)].map((id) => '<button data-book="' + id + '" class="' + (filters.book === id ? 'on' : '') + '">' + (id ? id : 'Both') + '</button>').join('');
    if (seg.innerHTML !== wanted) {
        seg.innerHTML = wanted;
        seg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
            filters.book = b.dataset.book;
            renderTrades(s);
        }));
    }
    const list = visibleTrades(s);
    if (!allTrades(s).length) {
        hint.textContent = '';
        el.innerHTML = '<div class="empty"><b>No closed trades yet.</b> A trade appears here when a position closes.</div>';
        return;
    }
    const w = s.window || {};
    hint.textContent = list.length + ' shown' + (w.trades_total && w.trades_total > allTrades(s).length ? ' · snapshot holds ' + allTrades(s).length + ' of ' + w.trades_total : '');
    if (!list.length) {
        el.innerHTML = '<div class="empty"><b>No trades match those filters.</b></div>';
        return;
    }
    el.innerHTML = '<div class="tl">' + list.map((t) => {
        const tags = t.tags.length ? '<div class="tags">' + t.tags.map((x) => '<span class="tagchip">' + esc(x) + '</span>').join('') + '</div>' : '';
        return '<div class="tlrow" data-id="' + esc(t.id) + '">' +
            '<div class="l1"><span class="dim" style="font-family:var(--mono);font-size:10px">' + esc(t.book) + '</span><b>' + esc(t.coin) + '</b>' +
            '<span class="side ' + (t.side > 0 ? 'long' : 'short') + '">' + (t.side > 0 ? 'long' : 'short') + '</span>' +
            (t.note ? '<span class="noteic">✎</span>' : '') + '</div>' +
            '<div class="l2"><span>' + istDate(new Date(t.tExit), false) + '</span><span>' + num(t.lots, 0) + ' lots</span><span>held ' + heldText(t.hold) + '</span></div>' +
            '<div class="pnl ' + cls(t.pnl) + '">' + inr(t.pnl) + '<small>' + inr(t.fees + t.funding) + ' cost</small></div>' +
            tags + '</div>';
    }).join('') + '</div>';
    el.querySelectorAll('.tlrow').forEach((row) => row.addEventListener('click', () => openTrade(row.dataset.id, s)));
}
function heldText(h) {
    if (!isFinite(h))
        return '—';
    if (h < 24)
        return Math.round(h) + 'h';
    const d = h / 24;
    return d < 14 ? d.toFixed(1) + 'd' : Math.round(d) + 'd';
}
function openTrade(id, s) {
    const t = allTrades(s).find((x) => x.id === id);
    if (!t)
        return;
    const sheet = document.getElementById('sheet');
    const panel = document.getElementById('sheetPanel');
    panel.innerHTML =
        '<button class="close" id="sheetClose" aria-label="close">×</button>' +
            '<h3>' + esc(t.coin) + ' <span class="side ' + (t.side > 0 ? 'long' : 'short') + '">' + (t.side > 0 ? 'long' : 'short') + '</span> <span class="dim" style="font-size:12px">book ' + esc(t.book) + '</span></h3>' +
            '<div class="dim" style="font-size:11.5px">' + esc(t.id) + ' · ' + esc(t.openedCycle || '?') + ' → ' + esc(t.closedCycle || '?') + '</div>' +
            '<div class="kv">' +
            '<span class="k">Entry</span><span class="v">' + num(t.entry, 6) + ' · ' + istDate(new Date(t.tEntry)) + '</span>' +
            '<span class="k">Exit</span><span class="v">' + num(t.exit, 6) + ' · ' + istDate(new Date(t.tExit)) + '</span>' +
            '<span class="k">Size</span><span class="v">' + num(t.lots, 0) + ' lots · ' + inr(Math.abs(t.lots * t.entry * s.fx), 0) + '</span>' +
            '<span class="k">Held</span><span class="v">' + heldText(t.hold) + '</span>' +
            '<span class="k">Fees</span><span class="v">' + inr(t.fees) + '</span>' +
            '<span class="k">Funding</span><span class="v">' + inr(t.funding) + '</span>' +
            '<span class="k">Realised</span><span class="v ' + cls(t.pnl) + '">' + inr(t.pnl) + '</span>' +
            '</div>' +
            '<div class="field"><label for="ntext">Your note on this trade</label>' +
            '<textarea class="notes" id="ntext" placeholder="Why it happened, what you expected, whether the system did what you thought.">' + esc(t.note) + '</textarea></div>' +
            '<div class="field"><label for="ntags">Tags, comma separated</label>' +
            '<input class="ctl" id="ntags" style="width:100%" value="' + esc(t.tags.join(', ')) + '" placeholder="flip, funding, expected-loss"></div>' +
            '<div class="field" style="display:flex;gap:8px">' +
            '<button class="btn pri" id="nsave" style="flex:1">Save note</button>' +
            '<button class="btn" id="nclear">Clear</button></div>' +
            '<div class="dim" style="font-size:10.5px;margin-top:9px">Saved in this browser only. Not synced, not sent anywhere. Export from Stats to keep them.</div>';
    sheet.classList.add('open');
    document.getElementById('sheetClose').addEventListener('click', () => sheet.classList.remove('open'));
    document.getElementById('nsave').addEventListener('click', () => {
        const note = document.getElementById('ntext').value;
        const tags = document.getElementById('ntags').value.split(',').map((x) => x.trim()).filter(Boolean);
        saveNote(t.id, note, tags);
        sheet.classList.remove('open');
        renderTrades(s);
        toast('Note saved on this device');
    });
    document.getElementById('nclear').addEventListener('click', () => {
        delete notes[t.id];
        try {
            localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
        }
        catch { /* ignore */ }
        t.note = '';
        t.tags = [];
        sheet.classList.remove('open');
        renderTrades(s);
    });
}
/* ------------------------------------------------------------------ calendar */
let calCursor = new Date();
function renderCalendar() {
    const s = snap;
    if (!s)
        return;
    const trades = allTrades(s);
    const byDay = new Map();
    trades.forEach((t) => {
        const k = dayKeyOf(t.tExit);
        const e = byDay.get(k) || { net: 0, n: 0, perBook: {} };
        e.net += t.pnl;
        e.n += 1;
        e.perBook[t.book] = (e.perBook[t.book] || 0) + t.pnl;
        byDay.set(k, e);
    });
    const cycleDays = new Map();
    s.books.forEach((b) => b.equitySeries.forEach((p) => {
        const k = dayKeyOf(p.t);
        const prev = cycleDays.get(k);
        cycleDays.set(k, { err: (prev && prev.err) || !!p.err, error: p.error || (prev && prev.error) });
    }));
    s.errors.forEach((e) => {
        const t = parseTime(e.at || e.t);
        if (isFinite(t))
            cycleDays.set(dayKeyOf(t), { err: true, error: e.what || e.detail });
    });
    const y = calCursor.getFullYear(), m = calCursor.getMonth();
    const first = new Date(y, m, 1);
    const startPad = (first.getDay() + 6) % 7;
    const daysInMonth = new Date(y, m + 1, 0).getDate();
    document.getElementById('calMonth').textContent = first.toLocaleString('en-IN', { month: 'long', year: 'numeric' });
    let monthNet = 0, monthN = 0;
    byDay.forEach((v, k) => {
        const [yy, mm] = k.split('-').map(Number);
        if (yy === y && mm === m + 1) {
            monthNet += v.net;
            monthN += v.n;
        }
    });
    document.getElementById('calTotal').innerHTML = (monthN ? monthN + ' trades · ' : 'no trades · ') +
        '<span class="' + cls(monthNet) + '">' + inr(monthNet) + '</span>';
    const cells = [];
    for (let i = 0; i < startPad; i++)
        cells.push('<div class="day out"></div>');
    const today = new Date();
    for (let d = 1; d <= daysInMonth; d++) {
        const key = y + '-' + String(m + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
        const agg = byDay.get(key);
        const cyc = cycleDays.get(key);
        let klass = 'day';
        klass += agg ? (agg.net > 0 ? ' win' : agg.net < 0 ? ' loss' : ' flat') : (cyc ? ' flat' : ' nocycle');
        if (cyc && cyc.err)
            klass += ' failed';
        if (d === today.getDate() && m === today.getMonth() && y === today.getFullYear())
            klass += ' today';
        cells.push('<div class="' + klass + '" data-d="' + key + '"><span class="d">' + d + '</span>' +
            (agg ? '<span class="v ' + cls(agg.net) + '">' + (agg.net >= 0 ? '+' : '−') + Math.abs(agg.net).toFixed(0) + '</span>' : '') + '</div>');
    }
    document.getElementById('calGrid').innerHTML = cells.join('');
    document.getElementById('calGrid').querySelectorAll('.day[data-d]').forEach((el) => el.addEventListener('click', () => showDay(el.dataset.d, s, byDay)));
}
function showDay(key, s, byDay) {
    const el = document.getElementById('calDay');
    document.getElementById('calGrid').querySelectorAll('.day').forEach((d) => d.classList.remove('sel'));
    const cell = document.getElementById('calGrid').querySelector('.day[data-d="' + key + '"]');
    if (cell)
        cell.classList.add('sel');
    const list = allTrades(s).filter((t) => dayKeyOf(t.tExit) === key);
    const cyc = s.books.map((b) => ({ b, p: b.equitySeries.find((p) => dayKeyOf(p.t) === key) })).filter((x) => x.p);
    const agg = byDay.get(key);
    let html = '<div class="body" style="border-top:1px solid var(--line)"><div class="b" style="margin-bottom:6px">' +
        esc(new Date(key + 'T12:00:00+05:30').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })) + '</div>';
    if (!cyc.length && !list.length)
        html += '<div class="dim" style="font-size:12px">No cycle ran and nothing closed: the system was not running that day.</div>';
    cyc.filter((x) => x.p && x.p.err).forEach((x) => {
        html += '<div class="banner stale" style="margin:0 0 8px"><b>Book ' + esc(x.b.id) + ': that cycle failed.</b> ' + esc(x.p.error || 'the snapshot records an error') + '</div>';
    });
    if (list.length) {
        html += '<div class="rows" style="margin-top:4px">' + list.map((t) => '<div class="row"><span class="k"><span class="dim">' + esc(t.book) + '</span> <b>' + esc(t.coin) + '</b> ' +
            (t.side > 0 ? 'long' : 'short') + ' · ' + num(t.lots, 0) + ' lots</span>' +
            '<span class="v ' + cls(t.pnl) + '">' + inr(t.pnl) + '</span></div>').join('') + '</div>';
        if (agg)
            html += '<div class="rows" style="margin-top:8px;border-top:1px solid var(--line);padding-top:8px"><div class="row"><span class="k b">Day total</span><span class="v b ' + cls(agg.net) + '">' + inr(agg.net) + '</span></div></div>';
    }
    else if (cyc.length) {
        html += '<div class="dim" style="font-size:12px;margin-top:4px">A cycle ran; no position closed that day.</div>';
    }
    html += '</div>';
    el.innerHTML = html;
}
/* ------------------------------------------------------------------ stats */
const METRICS = [
    ['Closed trades', 'n', (t) => t.n, (v) => String(v)],
    ['Win rate', 'win_rate', (t) => t.win_rate, (v) => v.toFixed(1) + '%'],
    ['Net', 'net', (t) => t.net, (v) => inr(v)],
    ['Expectancy per trade', 'expectancy', (t) => t.expectancy, (v) => inr(v)],
    ['Average win', 'avg_win', (t) => t.avg_win, (v) => inr(v)],
    ['Average loss', 'avg_loss', (t) => t.avg_loss, (v) => inr(v)],
    ['Profit factor', 'profit_factor', (t) => t.profit_factor, (v) => v.toFixed(2)],
    ['Largest win', 'largest_win', (t) => t.largest_win, (v) => inr(v)],
    ['Largest loss', 'largest_loss', (t) => t.largest_loss, (v) => inr(v)],
    ['Longest win streak', 'max_win_streak', (t) => t.max_win_streak, (v) => String(v)],
    ['Longest loss streak', 'max_loss_streak', (t) => t.max_loss_streak, (v) => String(v)],
    ['Average hold', 'avg_hold_h', (t) => t.avg_hold_h, (v) => heldText(v)],
    ['Total costs', 'total_costs', (t) => t.total_costs, (v) => inr(v)],
];
function selectedBook(s) {
    return s.books.find((b) => b.id === statBookId) || s.books[0];
}
function renderStats(s) {
    const cmp = document.getElementById('cmpStats');
    const heads = s.books.map((b) => '<th class="n">' + esc(b.id) + '</th>').join('');
    const rows = METRICS.map(([label, , get, fmt]) => '<tr><td>' + esc(label) + '</td>' + s.books.map((b) => {
        const t = b.stats && b.stats.trades;
        const v = t ? get(t) : null;
        const isPnl = ['net', 'expectancy', 'avg_win', 'avg_loss', 'largest_win', 'largest_loss'].includes(label.toLowerCase().replace(/ .*/, ''));
        return '<td class="n ' + (isPnl ? cls(v) : '') + '">' + (v == null || !isFinite(v) ? '—' : fmt(v)) + '</td>';
    }).join('') + '</tr>').join('');
    cmp.innerHTML = '<div class="scroll"><table class="cmp"><thead><tr><th>Metric</th>' + heads + '</tr></thead><tbody>' + rows + '</tbody></table></div>';
    const seg = document.getElementById('statBook');
    const wanted = s.books.map((b) => '<button data-b="' + b.id + '" class="' + (b.id === statBookId ? 'on' : '') + '">' + esc(b.id) + '</button>').join('');
    if (seg.innerHTML !== wanted) {
        seg.innerHTML = wanted;
        seg.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => {
            statBookId = b.dataset.b;
            renderStats(s);
        }));
    }
    const b = selectedBook(s);
    const st = b.stats;
    const t = st && st.trades;
    const grid = document.getElementById('statGrid');
    if (!t || !t.n) {
        grid.innerHTML = '<div class="empty" style="grid-column:1/-1"><b>No closed trades in book ' + esc(b.id) + ' yet.</b> Statistics appear when the first position closes.</div>';
    }
    else {
        const cards = [
            ['Win rate', t.win_rate.toFixed(1) + '%', '', t.wins + ' of ' + t.n],
            ['Average win', inr(t.avg_win), 'up', 'when right'],
            ['Average loss', inr(t.avg_loss), 'down', 'when wrong'],
            ['Profit factor', fin(t.profit_factor) ? t.profit_factor.toFixed(2) : '—', '', 'gross win / gross loss'],
            ['Expectancy', inr(t.expectancy), cls(t.expectancy), num(t.expectancy_vs_avg_loss) + ' × average loss'],
            ['Largest win', inr(t.largest_win), 'up', ''],
            ['Largest loss', inr(t.largest_loss), 'down', ''],
            ['Streaks', t.max_win_streak + 'W / ' + t.max_loss_streak + 'L', '', 'longest runs'],
        ];
        grid.innerHTML = cards.map(([l, v, c, sub]) => '<div class="stat"><div class="lbl">' + esc(l) + '</div><div class="val ' + c + '">' + esc(v) + '</div><div class="sub">' + esc(sub) + '</div></div>').join('');
    }
    renderHist('histPnl', st && st.pnl_hist, inr);
    document.getElementById('rHint').textContent = 'multiples of the average loss, not a fixed R';
    renderHist('histR', st && st.r_hist, (v) => num(v, 1) + '×');
    renderUnderwater(st);
    renderRolling(st);
    renderGroup('byCoin', st && st.by_coin);
    renderGroup('bySide', st && st.by_side);
    renderGroup('byDow', st && st.by_dow);
    renderGroup('byHold', st && st.by_hold);
    renderCosts(st);
}
function renderHist(id, h, fmt) {
    const el = document.getElementById(id);
    if (!h || !h.bins || !h.bins.length) {
        el.innerHTML = '<div class="empty">No trades to distribute.</div>';
        return;
    }
    const max = Math.max(...h.bins.map((b) => b.n), 1);
    el.innerHTML = '<div class="hist">' + h.bins.map((b) => '<div class="hb ' + (b.hi <= 0 ? 'neg' : 'pos') + '" style="height:' + Math.max(2, (b.n / max) * 100) + '%" title="' +
        fmt(b.lo) + ' to ' + fmt(b.hi) + ': ' + b.n + '"></div>').join('') + '</div>' +
        '<div class="histx"><span>' + fmt(h.min) + '</span><span>median ' + fmt(h.median) + '</span><span>' + fmt(h.max) + '</span></div>';
}
function renderUnderwater(st) {
    const el = document.getElementById('uwBody');
    if (!st || !st.underwater || st.underwater.length < 2) {
        el.innerHTML = '<div class="empty">No equity series to measure drawdown from.</div>';
        return;
    }
    const pts = st.underwater.map((p) => ({ t: p.t, v: p.dd }));
    const W = 640, H = 110, P = 6;
    const xs = pts.map((p) => p.t);
    const x0 = Math.min(...xs), x1 = Math.max(...xs);
    const minV = Math.min(...pts.map((p) => p.v), -0.01);
    const X = (t) => P + (x1 === x0 ? 0.5 : (t - x0) / (x1 - x0)) * (W - 2 * P);
    const Y = (v) => P + (v / minV) * (H - 2 * P);
    const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ',' + Y(p.v).toFixed(1)).join(' ');
    const area = d + ' L' + X(x1).toFixed(1) + ',' + P + ' L' + X(x0).toFixed(1) + ',' + P + ' Z';
    const eps = (st.equity && st.equity.episodes) || [];
    const deepest = st.equity && st.equity.max_dd_pct != null ? st.equity.max_dd_pct : 0;
    if (Math.abs(deepest) < 0.005) {
        el.innerHTML = '<div class="empty"><b>No drawdown yet.</b> Equity has not gone below its high-water mark, so there is nothing to plot. ' +
            'The line appears the first time a cycle closes below the peak.</div>';
        return;
    }
    el.innerHTML = '<svg viewBox="0 0 ' + W + ' ' + H + '" preserveAspectRatio="none" style="width:100%;height:110px;display:block">' +
        '<path d="' + area + '" fill="rgba(255,93,108,.18)"/><path d="' + d + '" fill="none" stroke="#ff5d6c" stroke-width="1.6"/></svg>' +
        '<div class="rows" style="margin-top:8px">' +
        '<div class="row"><span class="k">Deepest</span><span class="v down">' + pct(st.equity.max_dd_pct) + '</span></div>' +
        eps.slice(0, 4).map((e) => '<div class="row"><span class="k dim">' + istDate(new Date(e.peak_t), false) + ' → ' +
            istDate(new Date(e.trough_t), false) + (fin(e.recover_t) ? ' · recovered ' + istDate(new Date(e.recover_t), false) : ' · still under') +
            '</span><span class="v">' + pct(e.depth_pct) + '</span></div>').join('') +
        '</div>';
}
function renderRolling(st) {
    const el = document.getElementById('rollBody');
    if (!st || !st.rolling) {
        el.innerHTML = '<div class="empty">No trades yet.</div>';
        return;
    }
    el.innerHTML = '<div class="scroll"><table><thead><tr><th>Window</th><th>Trades</th><th>Net</th><th>Win</th><th>Per trade</th><th>PF</th></tr></thead><tbody>' +
        st.rolling.map((r) => '<tr><td>last ' + r.k + '</td><td class="n">' + r.n + '</td>' +
            '<td class="n ' + cls(r.net) + '">' + inr(r.net) + '</td>' +
            '<td class="n">' + (fin(r.win_rate) ? r.win_rate.toFixed(0) + '%' : '—') + '</td>' +
            '<td class="n ' + cls(r.expectancy) + '">' + (r.n ? inr(r.expectancy) : '—') + '</td>' +
            '<td class="n">' + (fin(r.profit_factor) ? r.profit_factor.toFixed(2) : '—') + '</td></tr>').join('') +
        '</tbody></table></div>';
}
function renderGroup(id, rows) {
    const el = document.getElementById(id);
    if (!rows || !rows.length) {
        el.innerHTML = '<div class="empty">Nothing to break down.</div>';
        return;
    }
    el.innerHTML = '<div class="scroll"><table><thead><tr><th>Group</th><th>Trades</th><th>Win</th><th>Net</th><th>Per trade</th><th>PF</th></tr></thead><tbody>' +
        rows.map((r) => '<tr><td>' + esc(r.label) + '</td><td class="n">' + r.n + '</td>' +
            '<td class="n">' + (fin(r.win_rate) ? r.win_rate.toFixed(0) + '%' : '—') + '</td>' +
            '<td class="n ' + cls(r.net) + '">' + inr(r.net) + '</td>' +
            '<td class="n ' + cls(r.avg) + '">' + inr(r.avg) + '</td>' +
            '<td class="n">' + (fin(r.profit_factor) ? r.profit_factor.toFixed(2) : '—') + '</td></tr>').join('') +
        '</tbody></table></div>';
}
function renderCosts(st) {
    const el = document.getElementById('costRows');
    const t = st && st.trades;
    if (!t) {
        el.innerHTML = '<div class="empty">No trades yet.</div>';
        return;
    }
    const rows = [
        ['Fees paid', inr(t.total_fees), 'measured on every fill'],
        ['Funding paid or received', inr(t.total_funding), 'carried while a position is open'],
        ['Costs as a share of gross', fin(t.cost_drag_pct) ? t.cost_drag_pct.toFixed(1) + '%' : '—', 'of the profit before costs'],
        ['Turnover', inr(t.turnover, 0), 'total notional traded'],
        ['Average position', inr(t.avg_notional, 0), 'per trade'],
        ['Time in market', fin(t.time_in_market_pct) ? t.time_in_market_pct.toFixed(0) + '%' : '—', 'share of the window holding something'],
    ];
    el.innerHTML = rows.map(([k, v, sub]) => '<div class="row"><span class="k">' + esc(k) + ' <span class="dim">· ' + esc(sub) + '</span></span><span class="v">' + esc(v) + '</span></div>').join('');
}
"use strict";
/* ------------------------------------------------------------------ model */
function renderModel() {
    const s = snap;
    if (!s)
        return;
    const ev = document.getElementById('evidenceBody');
    ev.innerHTML = s.books.map((b) => {
        const e = b.stats && b.stats.evidence;
        const eq = b.stats && b.stats.equity;
        if (!e)
            return '';
        const live = eq ? eq.total_pct : null;
        const diff = live != null ? live - e.model_pct : null;
        const ddLive = eq ? Math.abs(eq.max_dd_pct) : 0;
        const ddPct = Math.min(100, (ddLive / Math.abs(MODEL.oosDd)) * 100);
        const evPct = Math.min(100, (e.days / e.need_days) * 100);
        const verdict = e.days < 30
            ? '<b>' + Math.round(e.days) + ' days is not evidence.</b> At a Sharpe of ' + MODEL.oosSharpe.toFixed(2) + ' this book needs about ' +
                nf0.format(e.need_days) + ' trading days before its record can be told from luck; t is ' + num(e.t_stat) + '. ' +
                'A good week here is noise. What is worth watching is whether it does what it says, and whether drawdown runs past ' + Math.abs(MODEL.oosDd).toFixed(1) + '%.'
            : '<b>' + Math.round(e.days) + ' days against ' + nf0.format(e.need_days) + ' needed</b> (t = ' + num(e.t_stat) + ').';
        return '<div style="padding:2px 0 12px;border-bottom:1px solid var(--line);margin-bottom:12px">' +
            '<div class="rows">' +
            '<div class="row"><span class="k b">' + esc(b.label) + '</span><span class="v">' + Math.round(e.days) + ' days live</span></div>' +
            '<div class="row"><span class="k">Live return</span><span class="v ' + cls(live) + '">' + pct(live) + '</span></div>' +
            '<div class="row"><span class="k">Model expected over the same days</span><span class="v muted">' + pct(e.model_pct) + '</span></div>' +
            '<div class="row"><span class="k">Tracking difference</span><span class="v ' + cls(diff) + '">' +
            (diff == null ? '—' : (diff >= 0 ? '+' : '−') + Math.abs(diff).toFixed(2) + ' pp') + '</span></div>' +
            '</div>' +
            '<div class="bar" style="margin-top:9px"><div class="lab"><span>Drawdown used against the model\'s worst</span><span class="mono">' +
            ddLive.toFixed(1) + '% of ' + Math.abs(MODEL.oosDd).toFixed(1) + '%</span></div>' +
            '<div class="track"><div class="fill" style="width:' + ddPct.toFixed(1) + '%;background:' + (ddPct > 75 ? 'var(--down)' : 'var(--amber)') + '"></div></div></div>' +
            '<div class="bar"><div class="lab"><span>Evidence gathered</span><span class="mono">' + Math.round(e.days) + ' of ' + nf0.format(e.need_days) + ' days</span></div>' +
            '<div class="track"><div class="fill" style="width:' + Math.max(evPct, 0.8).toFixed(1) + '%;background:var(--blue)"></div></div></div>' +
            '<div class="verdict">' + verdict + '</div></div>';
    }).join('');
    const t = document.getElementById('trackRows');
    document.getElementById('trackHint').textContent = MODEL.source;
    t.innerHTML = s.books.map((b) => {
        const e = b.stats && b.stats.evidence;
        const eq = b.stats && b.stats.equity;
        if (!e)
            return '';
        return '<div class="row"><span class="k">' + esc(b.id) + ' live / model</span><span class="v">' +
            pct(eq ? eq.total_pct : null) + ' <span class="dim">vs</span> <span class="muted">' + pct(e.model_pct) + '</span></span></div>';
    }).join('');
    document.getElementById('trackVerdict').innerHTML =
        '<b>The model is the benchmark here, not the promise.</b> ' + MODEL.source + ': Sharpe ' + MODEL.oosSharpe.toFixed(2) +
            ', ' + MODEL.oosCagr.toFixed(1) + '% a year, worst drawdown ' + MODEL.oosDd.toFixed(1) + '%. A live book that beats it for a month has not beaten it; a live book whose drawdown passes ' +
            Math.abs(MODEL.oosDd).toFixed(1) + '% has broken it.';
    const bench = document.getElementById('benchBody');
    if (s.bench.length >= 2) {
        const btcPct = (s.bench[s.bench.length - 1].px / s.bench[0].px - 1) * 100;
        document.getElementById('benchHint').textContent = 'BTC daily closes from the venue, fetched in the browser';
        bench.innerHTML = '<div class="rows">' +
            '<div class="row"><span class="k">Holding BTC over the window</span><span class="v ' + cls(btcPct) + '">' + pct(btcPct) + '</span></div>' +
            s.books.map((b) => {
                const eq = b.stats && b.stats.equity;
                const v = eq ? eq.total_pct : null;
                const gap = v != null ? v - btcPct : null;
                return '<div class="row"><span class="k">' + esc(b.id) + ' against that</span><span class="v ' + cls(gap) + '">' +
                    (gap == null ? '—' : (gap >= 0 ? '+' : '−') + Math.abs(gap).toFixed(2) + ' pp') + '</span></div>';
            }).join('') + '</div>' +
            '<div class="verdict">' + (btcPct >= 0
            ? 'In a market that went up, doing nothing would have paid. That comparison is here so a profitable month is not mistaken for a working system.'
            : 'The market fell over this window, so holding would have lost money. Beating that is not an edge by itself: the question is whether the book made money on its own or only lost less than the thing it is measured against.') + '</div>';
    }
    else {
        document.getElementById('benchHint').textContent = 'not available';
        bench.innerHTML = '<div class="empty"><b>No benchmark series.</b> The snapshot has no price series and the venue feed could not be reached from this browser, so no comparison is shown rather than a made-up one.</div>';
    }
    document.getElementById('modelRows').innerHTML = [
        ['Sharpe, out of sample', MODEL.oosSharpe.toFixed(2)],
        ['Return a year, out of sample', MODEL.oosCagr.toFixed(1) + '%'],
        ['Worst drawdown, out of sample', MODEL.oosDd.toFixed(1) + '%'],
        ['Sharpe, seven years', MODEL.sevenSharpe.toFixed(2)],
        ['Return a year, seven years', MODEL.sevenCagr.toFixed(1) + '%'],
        ['Volatility target', MODEL.volTarget + '% a year'],
    ].map(([k, v]) => '<div class="row"><span class="k">' + esc(k) + '</span><span class="v">' + esc(v) + '</span></div>').join('');
    document.getElementById('modelNote').innerHTML =
        'Both books are measured against the same published backtest, because that is the only honest expectation available. ' +
            'At this capital the contract minimum, not the risk rule, decides most positions, so the live book will drift from the backtest for reasons that have nothing to do with skill. ' +
            'The number that matters is not the return; it is whether the drift stays explainable.';
}
/* ------------------------------------------------------------------ report */
function months(s) {
    const set = new Set();
    allTrades(s).forEach((t) => set.add(dayKeyOf(t.tExit).slice(0, 7)));
    return Array.from(set).sort().reverse();
}
function renderReport() {
    const s = snap;
    if (!s)
        return;
    const sel = document.getElementById('repMonth');
    const list = months(s);
    if (!list.length) {
        document.getElementById('reportBody').innerHTML = '<div class="card"><div class="empty"><b>No trades to report on yet.</b></div></div>';
        return;
    }
    if (!sel.options.length || !list.includes(sel.value)) {
        sel.innerHTML = list.map((m) => '<option value="' + m + '">' + new Date(m + '-01T12:00:00+05:30').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' }) + '</option>').join('');
        sel.value = list[0];
    }
    const month = sel.value;
    const trades = allTrades(s).filter((t) => dayKeyOf(t.tExit).slice(0, 7) === month).sort((a, b) => a.tExit - b.tExit);
    const monthName = new Date(month + '-01T12:00:00+05:30').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
    const perBook = s.books.map((b) => {
        const ts = trades.filter((t) => t.book === b.id);
        const net = ts.reduce((a, t) => a + t.pnl, 0);
        const wins = ts.filter((t) => t.pnl > 0).length;
        const costs = ts.reduce((a, t) => a + t.fees + t.funding, 0);
        return { b, ts, net, wins, costs };
    });
    const totalNet = trades.reduce((a, t) => a + t.pnl, 0);
    const btcWindow = s.bench.length >= 2 ? (s.bench[s.bench.length - 1].px / s.bench[0].px - 1) * 100 : null;
    const html = '<div class="rep" id="repPage">' +
        '<h1>Delta algo — ' + esc(monthName) + '</h1>' +
        '<div class="muted" style="font-size:11px">Demo account at ' + esc(s.venue) + ' · ' + s.books.length + ' books on the same data · generated ' +
        new Date().toLocaleDateString('en-IN', { day: '2-digit', month: 'long', year: 'numeric', timeZone: 'Asia/Kolkata' }) +
        ' from ' + trades.length + ' closed trades</div>' +
        '<h2>The month</h2>' +
        '<div class="scroll"><table><thead><tr><th>Book</th><th>Trades</th><th>Win</th><th>Net</th><th>Return</th></tr></thead><tbody>' +
        perBook.map((p) => '<tr><td>' + esc(p.b.label) + '</td><td>' + p.ts.length + '</td>' +
            '<td>' + (p.ts.length ? Math.round((p.wins / p.ts.length) * 100) + '%' : '—') + '</td>' +
            '<td class="' + cls(p.net) + '">' + inr(p.net) + '</td>' +
            '<td class="' + cls(bookReturn(p.b)) + '">' + pct(bookReturn(p.b)) + '</td></tr>').join('') +
        '<tr><td><b>Both</b></td><td>' + trades.length + '</td><td>' + (trades.length ? Math.round((trades.filter((t) => t.pnl > 0).length / trades.length) * 100) + '%' : '—') + '</td>' +
        '<td class="' + cls(totalNet) + '"><b>' + inr(totalNet) + '</b></td><td>—</td></tr>' +
        '</tbody></table></div>' +
        '<h2>The trades</h2>' +
        '<div class="scroll"><table><thead><tr><th>Closed</th><th>Coin</th><th>Side</th><th>Lots</th><th>Entry</th><th>Realised</th></tr></thead><tbody>' +
        trades.map((t) => '<tr><td>' + istDate(new Date(t.tExit), false) + '</td><td>' + esc(t.coin) + ' <span class="dim">' + esc(t.book) + '</span></td>' +
            '<td>' + (t.side > 0 ? 'long' : 'short') + '</td><td>' + num(t.lots, 0) + '</td><td>' + num(t.entry, 4) + '</td>' +
            '<td class="' + cls(t.pnl) + '">' + inr(t.pnl) + '</td></tr>').join('') +
        '</tbody></table></div>' +
        '<h2>Equity and drawdown</h2>' +
        '<div class="scroll"><table><thead><tr><th>Book</th><th>Equity now</th><th>Peak</th><th>Worst drawdown</th><th>Since start</th></tr></thead><tbody>' +
        s.books.map((b) => {
            const eq = b.stats && b.stats.equity;
            return '<tr><td>' + esc(b.label) + '</td><td>' + inr(b.equityInr) + '</td><td>' + (eq ? inr(eq.peak) : '—') + '</td>' +
                '<td>' + (eq ? pct(eq.max_dd_pct) : '—') + '</td><td>' + pct(bookReturn(b)) + '</td></tr>';
        }).join('') + '</tbody></table></div>' +
        '<h2>Against the benchmark</h2>' +
        '<p class="muted">Holding BTC over the same window: ' + (btcWindow == null ? 'not available' : pct(btcWindow)) +
        '. Both books are measured against the same published backtest: Sharpe ' + MODEL.oosSharpe.toFixed(2) + ', ' + MODEL.oosCagr.toFixed(1) +
        '% a year, worst drawdown ' + MODEL.oosDd.toFixed(1) + '%.</p>' +
        '<p class="muted" style="font-size:10.5px">Every figure in this report is computed from the trade records in the published snapshot. ' +
        'At a Sharpe near 0.5, a month of results cannot distinguish skill from luck; this report is a record of behaviour, not evidence of an edge.</p>' +
        '</div>';
    document.getElementById('reportBody').innerHTML = html;
}
/* ------------------------------------------------------------------ exports */
function statsCsv(s) {
    const rows = ['metric,' + s.books.map((b) => 'book_' + b.id).join(',')];
    METRICS.forEach(([label, key, get]) => {
        const vals = s.books.map((b) => {
            const t = b.stats && b.stats.trades;
            if (!t)
                return '';
            const v = get(t);
            return v == null || !isFinite(v) ? '' : String(Number(v).toFixed(4));
        });
        rows.push('"' + label + '",' + vals.join(','));
    });
    const extra = [
        ['equity_inr', (b) => b.equityInr],
        ['return_pct', (b) => bookReturn(b)],
        ['max_drawdown_pct', (b) => (b.stats && b.stats.equity ? b.stats.equity.max_dd_pct : null)],
        ['days_live', (b) => (b.stats && b.stats.evidence ? b.stats.evidence.days : null)],
    ];
    extra.forEach(([label, get]) => rows.push('"' + label + '",' + s.books.map((b) => { const v = get(b); return v == null || !isFinite(v) ? '' : Number(v).toFixed(4); }).join(',')));
    return rows.join('\n') + '\n';
}
function tradesCsv(s) {
    const list = visibleTrades(s);
    if (!list.length)
        return 'no trades\n';
    const head = 'trade_id,book,coin,side,lots,entry_time_ist,entry_price,exit_time_ist,exit_price,fees_inr,funding_inr,realised_inr,holding_hours,opened_cycle,closed_cycle,note,tags';
    const rows = list.map((t) => [
        t.id, t.book, t.coin, t.side > 0 ? 'long' : 'short', t.lots,
        istDate(new Date(t.tEntry)), t.entry, istDate(new Date(t.tExit)), t.exit,
        t.fees.toFixed(2), t.funding.toFixed(2), t.pnl.toFixed(2), t.hold.toFixed(1),
        t.openedCycle, t.closedCycle,
        '"' + (t.note || '').replace(/"/g, '""') + '"',
        '"' + t.tags.join(' ') + '"',
    ].join(','));
    return head + '\n' + rows.join('\n') + '\n';
}
function notesJson(s) {
    const out = { exported_at: new Date().toISOString(), device_only: true, notes: {} };
    allTrades(s).forEach((t) => {
        const n = notes[t.id];
        if (n && (n.note || n.tags.length)) {
            out.notes[t.id] = { coin: t.coin, book: t.book, exit: new Date(t.tExit).toISOString(), note: n.note, tags: n.tags, updated: n.updated };
        }
    });
    out.count = Object.keys(out.notes).length;
    return JSON.stringify(out, null, 1);
}
/* ------------------------------------------------------------------ controls */
function wireControls() {
    const on = (id, ev, fn) => {
        const el = document.getElementById(id);
        if (el)
            el.addEventListener(ev, fn);
    };
    const rerender = () => { if (snap)
        renderTrades(snap); };
    on('fCoin', 'input', (e) => { filters.coin = e.target.value; rerender(); });
    on('fSide', 'change', (e) => { filters.side = e.target.value; rerender(); });
    on('fResult', 'change', (e) => { filters.result = e.target.value; rerender(); });
    on('fTag', 'input', (e) => { filters.tag = e.target.value; rerender(); });
    on('fFrom', 'change', (e) => { filters.from = e.target.value; rerender(); });
    on('fTo', 'change', (e) => { filters.to = e.target.value; rerender(); });
    on('fClear', 'click', () => {
        filters = { book: '', coin: '', side: '', result: '', tag: '', from: '', to: '' };
        ['fCoin', 'fTag', 'fFrom', 'fTo'].forEach((id) => (document.getElementById(id).value = ''));
        document.getElementById('fSide').value = '';
        document.getElementById('fResult').value = '';
        rerender();
    });
    on('expTrades', 'click', () => {
        if (!snap)
            return;
        download('delta-trades-' + new Date().toISOString().slice(0, 10) + '.csv', 'text/csv', tradesCsv(snap));
    });
    on('expAll', 'click', () => {
        if (!snap)
            return;
        filters = { book: '', coin: '', side: '', result: '', tag: '', from: '', to: '' };
        download('delta-trades-all.csv', 'text/csv', tradesCsv(snap));
    });
    on('expStats', 'click', () => { if (snap)
        download('delta-stats.csv', 'text/csv', statsCsv(snap)); });
    on('expNotes', 'click', () => { if (snap)
        download('delta-notes.json', 'application/json', notesJson(snap)); });
    on('impNotes', 'change', (e) => {
        const f = e.target.files && e.target.files[0];
        if (!f)
            return;
        const r = new FileReader();
        r.onload = () => {
            try {
                const j = JSON.parse(String(r.result));
                const incoming = j.notes || j;
                let n = 0;
                Object.keys(incoming).forEach((k) => {
                    const v = incoming[k];
                    if (v && typeof v === 'object') {
                        notes[k] = { note: String(v.note || ''), tags: Array.isArray(v.tags) ? v.tags : [], updated: Number(v.updated) || Date.now() };
                        n++;
                    }
                });
                localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
                if (snap) {
                    loadNotes();
                    renderTrades(snap);
                    renderStats(snap);
                }
                toast('Imported ' + n + ' notes onto this device');
            }
            catch {
                toast('That file could not be read as notes.');
            }
        };
        r.readAsText(f);
    });
    on('calPrev', 'click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() - 1, 1); renderCalendar(); });
    on('calNext', 'click', () => { calCursor = new Date(calCursor.getFullYear(), calCursor.getMonth() + 1, 1); renderCalendar(); });
    on('repMonth', 'change', () => renderReport());
    on('repPrint', 'click', () => window.print());
    on('repCsv', 'click', () => {
        if (!snap)
            return;
        const sel = document.getElementById('repMonth');
        const month = sel.value;
        const list = allTrades(snap).filter((t) => dayKeyOf(t.tExit).slice(0, 7) === month);
        const head = 'trade_id,book,coin,side,lots,entry_time_ist,entry_price,exit_time_ist,exit_price,fees_inr,funding_inr,realised_inr,holding_hours';
        const rows = list.map((t) => [t.id, t.book, t.coin, t.side > 0 ? 'long' : 'short', t.lots,
            istDate(new Date(t.tEntry)), t.entry, istDate(new Date(t.tExit)), t.exit,
            t.fees.toFixed(2), t.funding.toFixed(2), t.pnl.toFixed(2), t.hold.toFixed(1)].join(','));
        download('delta-' + month + '.csv', 'text/csv', head + '\n' + rows.join('\n') + '\n');
    });
    document.getElementById('sheet').addEventListener('click', (e) => {
        if (e.target.id === 'sheet')
            e.target.classList.remove('open');
    });
}
boot();
