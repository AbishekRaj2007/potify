/**
 * The dashboard page: plain HTML + a little script, no framework. Everything that comes from the bucket or
 * seed.json is put on the page with textContent (never innerHTML), so a song title cannot inject markup.
 */
import { ALLOWED_LICENSES } from '@swarmplay/core';

export const PAGE = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Swarmplay dashboard</title>
<style>
  :root { --bg:#101114; --panel:#1b1c20; --line:#34363d; --text:#f4f1ea; --dim:#a4a6ad; --pink:#ff5fb7; --ok:#3ddc84; --warn:#f5a524; --bad:#ff6b6b; }
  * { box-sizing:border-box } body { margin:0; background:var(--bg); color:var(--text); font:15px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace; }
  header { padding:18px 24px; border-bottom:1px solid var(--line); display:flex; gap:24px; align-items:baseline; flex-wrap:wrap }
  h1 { margin:0; font-size:18px } nav button { background:none; border:1px solid var(--line); color:var(--text); padding:6px 14px; cursor:pointer; font:inherit }
  nav button.on { background:var(--text); color:var(--bg) } main { padding:24px; max-width:1100px }
  .panel { background:var(--panel); border:1px solid var(--line); border-right:4px solid var(--pink); padding:18px; margin-bottom:18px }
  table { width:100%; border-collapse:collapse } th,td { text-align:left; padding:8px 10px; border-bottom:1px solid var(--line); vertical-align:top }
  th { color:var(--dim); font-weight:normal } .dim { color:var(--dim) } .tag { border:1px solid var(--line); padding:1px 8px; font-size:13px }
  .published{color:var(--ok)} .uploaded,.not-uploaded{color:var(--warn)} .orphan,.blocked{color:var(--bad)}
  label { display:block; margin:12px 0 4px; color:var(--dim) } input,select { width:100%; background:var(--bg); color:var(--text); border:1px solid var(--line); padding:8px; font:inherit }
  button.act { background:var(--text); color:var(--bg); border:0; padding:8px 16px; cursor:pointer; font:inherit; margin-top:16px }
  button.small { background:none; color:var(--text); border:1px solid var(--line); padding:3px 10px; cursor:pointer; font:inherit }
  .grid { display:grid; grid-template-columns:repeat(auto-fit,minmax(220px,1fr)); gap:14px } .stat b { display:block; font-size:22px }
  #msg { margin:0 0 16px; padding:10px 14px; border:1px solid var(--line); display:none } #msg.err { border-color:var(--bad); color:var(--bad) } #msg.ok { border-color:var(--ok); color:var(--ok) }
  .hidden { display:none } audio { width:100%; margin-top:10px }
</style></head><body>
<header><h1>Swarmplay dashboard</h1><span class="dim">this Mac only</span>
<nav><button data-tab="songs" class="on">Songs</button> <button data-tab="add">Add song</button> <button data-tab="health">Health</button></nav></header>
<main>
<div id="msg"></div>
<section id="songs" class="panel"><div id="songsBody" class="dim">Loading…</div><audio id="player" controls class="hidden"></audio></section>
<section id="add" class="panel hidden">
  <p class="dim">Only music you may share (Creative Commons, public domain or artist-granted). With a source link, the license is read from that page; without one, confirm it is your own work.</p>
  <label>Audio file (.m4a .mp3 .flac .ogg)</label><input id="f_file" type="file" accept=".m4a,.mp3,.flac,.ogg,audio/*">
  <label>Source link (optional: the track's own page)</label><input id="f_sourceUrl" placeholder="https://…">
  <label style="display:flex;gap:8px;align-items:center;margin-top:8px"><input id="f_own" type="checkbox" style="width:auto"> No source link: this is my own work and I hold the rights</label>
  <p id="summary" class="dim"></p>
  <details id="extra"><summary class="dim">Edit details</summary>
    <label>Title</label><input id="f_title"><label>Artist</label><input id="f_artist"><label>Album (optional)</label><input id="f_album">
    <label>License</label><select id="f_license"><option value="">choose…</option>${ALLOWED_LICENSES.map((l) => `<option>${l}</option>`).join('')}</select>
    <label>License link (only for artist-granted)</label><input id="f_licenseUrl" placeholder="https://…">
    <div class="grid"><div><label>Duration (seconds)</label><input id="f_duration" type="number" min="1"></div>
    <div><label>Bitrate kbps</label><input id="f_bitrate" type="number" min="1"></div></div>
  </details>
  <button class="act" id="uploadBtn">Upload and publish</button>
</section>
<section id="health" class="panel hidden"><div id="healthBody" class="dim">Loading…</div></section>
</main>
<script>
const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const e = document.createElement(tag); if (text !== undefined) e.textContent = text; if (cls) e.className = cls; return e; };
const mb = (n) => (n / 1048576).toFixed(2) + ' MiB';
function say(text, kind) { const m = $('msg'); m.textContent = text; m.className = kind || ''; m.style.display = text ? 'block' : 'none'; }
async function api(path, opts) {
  const r = await fetch(path, opts); const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ('HTTP ' + r.status)); return j;
}
document.querySelectorAll('nav button').forEach((b) => b.onclick = () => {
  document.querySelectorAll('nav button').forEach((x) => x.classList.toggle('on', x === b));
  for (const s of ['songs','add','health']) $(s).classList.toggle('hidden', s !== b.dataset.tab);
  if (b.dataset.tab === 'songs') loadSongs(); if (b.dataset.tab === 'health') loadHealth();
});
const STATE = { published:'published', uploaded:'stored, not in catalog', 'not-uploaded':'not uploaded', orphan:'stored, no catalog entry', blocked:'blocked' };

async function loadSongs() {
  const body = $('songsBody'); body.textContent = 'Loading…';
  try {
    const rows = await api('/api/songs'); body.textContent = '';
    if (!rows.length) { body.textContent = 'No songs yet. Use "Add song".'; return; }
    const t = el('table'); const hr = el('tr');
    for (const h of ['Song','License','Size','Loudness','State','']) hr.append(el('th', h)); t.append(hr);
    for (const r of rows) {
      const tr = el('tr'); const c1 = el('td'); c1.append(el('div', r.title)); c1.append(el('div', r.artist, 'dim'));
      const loud = el('td', r.loudnessLufs === null ? 'not measured' : r.loudnessLufs.toFixed(1) + ' LUFS', r.loudnessLufs === null ? 'dim' : '');
      if (r.loudnessLufs === null) loud.title = 'Players cannot even out the volume of this song. Re-add it with ffmpeg installed to measure it.';
      tr.append(c1, el('td', r.license || '-'), el('td', r.sizeBytes ? mb(r.sizeBytes) : '-'), loud, el('td'));
      tr.children[4].append(el('span', STATE[r.state] || r.state, 'tag ' + r.state));
      const act = el('td');
      if (r.url && r.state !== 'blocked') { const p = el('button', 'Play', 'small'); p.onclick = () => { const a = $('player'); a.src = r.url; a.classList.remove('hidden'); a.play(); }; act.append(p, ' '); }
      if (r.sha256 && r.state !== 'blocked' && r.state !== 'orphan') { const m = el('button', 'Mirrors (' + r.mirrors.length + ')', 'small'); m.title = r.mirrors.join('\\n') || 'No mirrors: only the primary link serves this song'; m.onclick = () => editMirrors(r); act.append(m, ' '); const s = el('button', 'Mirror on site', 'small'); s.title = 'Copy this song into the web app so the deployed site serves it too'; s.onclick = () => siteMirror(r); act.append(s, ' '); }
      if (r.sha256 && r.state !== 'blocked') { const x = el('button', 'Take down', 'small'); x.onclick = () => takedown(r); act.append(x); }
      tr.append(act); t.append(tr);
    }
    body.append(t);
  } catch (e) { body.textContent = ''; say(e.message, 'err'); }
}
async function siteMirror(r) {
  if (!confirm('Copy "' + r.title + '" into the web app (apps/web/public/mirror) and add the site as a mirror? You then commit and deploy that file.')) return;
  try { const o = await api('/api/site-mirror', { method:'POST', headers:{ 'x-dashboard':'1', 'content-type':'application/json' }, body: JSON.stringify({ sha256: r.sha256 }) });
    say('Copied to ' + o.file + ' and added ' + o.url + ' as a mirror. Commit and deploy that file so the site serves it.', 'ok'); loadSongs();
  } catch (e) { say(e.message, 'err'); }
}
async function editMirrors(r) {
  const text = prompt('Extra https links serving the IDENTICAL file, one per line or separated by spaces (max 8). Leave empty to remove all.', r.mirrors.join(' '));
  if (text === null) return;
  const mirrors = text.split(/\\s+/).filter(Boolean);
  try { const o = await api('/api/mirrors', { method:'POST', headers:{ 'x-dashboard':'1', 'content-type':'application/json' }, body: JSON.stringify({ sha256: r.sha256, mirrors }) });
    say('Saved ' + o.mirrors.length + ' mirror(s) and re-signed the catalog.', 'ok'); loadSongs();
  } catch (e) { say(e.message, 'err'); }
}
async function takedown(r) {
  if (!confirm('Block "' + r.title + '"? Every device drops it on its next catalog update.')) return;
  const del = confirm('Also delete the files from ButterDB? (Needs a key with delete permission. Cancel keeps them stored.)');
  try { const o = await api('/api/block', { method:'POST', headers:{ 'x-dashboard':'1', 'content-type':'application/json' }, body: JSON.stringify({ sha256: r.sha256, deleteFromBucket: del }) });
    say('Blocked and catalog re-signed.' + (o.deleted.length ? ' Deleted ' + o.deleted.length + ' file(s).' : ''), 'ok'); loadSongs();
  } catch (e) { say(e.message, 'err'); }
}
async function loadHealth() {
  const body = $('healthBody'); body.textContent = 'Checking…';
  try {
    const h = await api('/api/health'); body.textContent = ''; const g = el('div', undefined, 'grid');
    const stat = (label, value, ok) => { const d = el('div', undefined, 'stat'); d.append(el('span', label, 'dim'), el('b', value, ok === undefined ? '' : ok ? 'published' : 'blocked')); g.append(d); };
    stat('ButterDB (this Mac)', h.local.ok ? 'up' : 'down' + (h.local.error ? ': ' + h.local.error : ''), h.local.ok);
    stat('Public address', h.public.ok ? 'reachable (HTTP ' + h.public.status + ')' : 'not reachable' + (h.public.error ? ': ' + h.public.error : ''), h.public.ok);
    stat('CORS for ' + h.cors.origin, h.cors.ok ? 'allowed' : 'not allowed', h.cors.ok);
    stat('Bucket "' + h.bucket + '"', h.objects + ' files, ' + mb(h.bytes));
    stat('Signed catalog', h.catalog ? h.catalog.tracks + ' songs, ' + h.catalog.blocked + ' blocked' : 'none yet');
    if (h.catalog) stat('Last signed', new Date(h.catalog.updatedAt).toLocaleString());
    body.append(g);
    const src = el('div'); src.append(el('h3', 'Song links'), el('p', 'Checking every link of every song…', 'dim')); body.append(src);
    loadSources(src);
  } catch (e) { body.textContent = ''; say(e.message, 'err'); }
}
const RISK = { unplayable: 'no working link', 'single-source': 'one working link', ok: 'ok' };
async function loadSources(box) {
  try {
    const rows = await api('/api/sources'); box.lastChild.remove();
    if (!rows.length) { box.append(el('p', 'No songs yet.', 'dim')); return; }
    const flagged = rows.filter((r) => r.risk !== 'ok').length;
    box.append(el('p', flagged ? flagged + ' song(s) have fewer than two working links: add a mirror ("Mirror on site" on the Songs screen).' : 'Every song has at least two working links.', flagged ? 'err' : 'dim'));
    const t = el('table'); const hr = el('tr');
    for (const h of ['Song', 'Links', 'Details']) hr.append(el('th', h)); t.append(hr);
    for (const r of rows) {
      const tr = el('tr'); const c1 = el('td'); c1.append(el('div', r.title), el('div', r.artist, 'dim'));
      const c2 = el('td'); c2.append(el('span', r.working + '/' + r.sources.length + ' · ' + RISK[r.risk], 'tag ' + (r.risk === 'ok' ? 'published' : 'blocked')));
      const c3 = el('td');
      for (const s of r.sources) c3.append(el('div', (s.ok ? '✓ ' : '✗ ') + s.role + ': ' + new URL(s.url).host + (s.ok ? ' · ' + s.ms + ' ms' : ' · ' + s.problem), s.ok ? '' : 'dim'));
      tr.append(c1, c2, c3); t.append(tr);
    }
    box.append(t);
  } catch (e) { box.lastChild.remove(); box.append(el('p', 'Could not check links: ' + e.message, 'err')); }
}
let licenseNote = "";
function summarize() {
  const miss = [];
  if (!$("f_title").value.trim()) miss.push("title");
  if (!$("f_artist").value.trim()) miss.push("artist");
  if (!$("f_license").value) miss.push("license");
  if (!($("f_duration").value > 0)) miss.push("duration");
  const parts = [$("f_title").value || "(no title)", $("f_artist").value || "(no artist)"];
  if ($("f_duration").value) parts.push($("f_duration").value + " s, " + $("f_bitrate").value + " kbps");
  if ($("f_license").value) parts.push($("f_license").value);
  $("summary").textContent = parts.join(" · ") + (licenseNote ? " — " + licenseNote : "") + (miss.length ? " — missing: " + miss.join(", ") + " (fill in under Edit details)" : "");
  if (miss.length) $("extra").open = true;
}
["f_title","f_artist","f_album","f_license","f_duration","f_bitrate"].forEach((id) => $(id).addEventListener("input", summarize));
$("f_file").onchange = () => {
  const f = $("f_file").files[0]; if (!f) return;
  const a = new Audio(); a.preload = "metadata"; const u = URL.createObjectURL(f);
  a.onloadedmetadata = () => { if (isFinite(a.duration) && a.duration > 0) { $("f_duration").value = Math.round(a.duration); $("f_bitrate").value = Math.max(1, Math.round(f.size * 8 / a.duration / 1000)); } URL.revokeObjectURL(u); summarize(); };
  a.src = u; $("f_album").value = ""; $("f_artist").value = ""; $("f_title").value = f.name.replace(/\\.[^.]+$/, "");
  fetch("/api/probe", { method: "POST", headers: { "x-dashboard": "1" }, body: f }).then((r) => r.json()).then((t) => {
    if (t.title) $("f_title").value = t.title; if (t.artist) $("f_artist").value = t.artist; if (t.album) $("f_album").value = t.album; summarize();
  }).catch(() => summarize());
};
let srcTimer;
$("f_sourceUrl").addEventListener("input", () => {
  clearTimeout(srcTimer); const url = $("f_sourceUrl").value.trim();
  if (!/^https:\\/\\//.test(url)) { licenseNote = ""; return; }
  srcTimer = setTimeout(async () => {
    licenseNote = "checking the source page for a license…"; summarize();
    try {
      const r = await api("/api/source", { method: "POST", headers: { "x-dashboard": "1", "content-type": "application/json" }, body: JSON.stringify({ url }) });
      if (r.license) { $("f_license").value = r.license; licenseNote = "license read from the source page"; }
      else { $("f_license").value = ""; licenseNote = r.note || "no clear license found on that page, choose it under Edit details"; }
    } catch (e) { licenseNote = "could not check the page"; }
    summarize();
  }, 600);
});
$("uploadBtn").onclick = async () => {
  const f = $("f_file").files[0]; if (!f) return say("Choose an audio file first.", "err");
  if (!$("f_sourceUrl").value.trim() && !$("f_own").checked) return say("Paste the source link, or tick that this is your own work.", "err");
  if (!$("f_license").value) { $("extra").open = true; return say("Choose a license under Edit details (it could not be read from the source page).", "err"); }
  const q = new URLSearchParams({ fileName: f.name, title: $("f_title").value, artist: $("f_artist").value, album: $("f_album").value,
    durationS: $("f_duration").value, bitrateKbps: $("f_bitrate").value, license: $("f_license").value, licenseUrl: $("f_licenseUrl").value, sourceUrl: $("f_sourceUrl").value, ownWork: $("f_own").checked ? "1" : "0" });
  const btn = $("uploadBtn"); btn.disabled = true; say("Uploading to ButterDB… this can take a while through Telegram.", "");
  try { const o = await api("/api/add?" + q, { method: "POST", headers: { "x-dashboard": "1" }, body: f });
    say("Done: " + o.slug + (o.uploaded ? " uploaded" : " was already stored") + " and the catalog is re-signed. Commit apps/web/public/catalog/default.json and deploy.", "ok");
    document.querySelector("[data-tab=songs]").click();
  } catch (e) { say(e.message, "err"); } finally { btn.disabled = false; }
};
loadSongs();
</script></body></html>`;
