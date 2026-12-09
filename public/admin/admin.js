const $ = (s) => document.querySelector(s);
let token, allMsgs = [];

// Helper untuk memanggil API POST JSON
async function api(url, data) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// Login admin dan buka koneksi SSE
async function login() {
  const r = await api('/admin/api/login', { password: $('#password').value });
  if (r.status !== 200) {
    $('#loginMsg').textContent = r.data.message || 'Login gagal';
    return;
  }
  token = r.data.token;
  $('#login').hidden = true;
  $('#panel').hidden = false;

  const es = new EventSource('/admin/api/stream?token=' + encodeURIComponent(token));
  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    $('#max').value = d.maxClients;
    allMsgs = d.messages;
    renderClients(d);
    renderMsgs();
  });
  es.addEventListener('clients', (e) => renderClients(JSON.parse(e.data)));
  es.addEventListener('message', (e) => {
    allMsgs.push(JSON.parse(e.data));
    renderMsgs();
  });
}

// Render daftar client aktif dan antrian menunggu slot
function renderClients(d) {
  $('#status').textContent = `Aktif ${d.clients.length} / Kapasitas ${d.maxClients}`;

  const box = $('#clients');
  box.innerHTML = '';
  if (!d.clients.length) box.textContent = 'Belum ada client.';
  d.clients.forEach((c) => {
    const row = document.createElement('div');
    row.className = 'row';
    const n = document.createElement('span');
    n.textContent = (c.online ? '● ' : '○ ') + c.name;
    if (c.online) n.className = 'dot';
    const b = document.createElement('button');
    b.className = 'danger';
    b.textContent = 'Kick';
    b.onclick = () => api('/admin/api/kick', { token, name: c.name });
    row.append(n, b);
    box.append(row);
  });

  const w = $('#waiting');
  w.innerHTML = '';
  if (!d.waiting.length) w.textContent = 'Tidak ada antrian.';
  d.waiting.forEach((n) => {
    const r = document.createElement('div');
    r.className = 'row';
    r.textContent = '⏳ ' + n;
    w.append(r);
  });
}

// Render monitor pesan secara aman dengan textContent
function renderMsgs() {
  const f = $('#filter').value;
  const box = $('#msgs');
  box.innerHTML = '';
  allMsgs
    .filter((m) => f === 'ALL' || m.type === f)
    .forEach((m) => {
      const d = document.createElement('div');
      d.className = 'msg ' + m.type;
      const meta = document.createElement('div');
      meta.className = 'meta';
      const tujuan = m.type === 'SEMUA' ? 'SEMUA (' + m.to.join(', ') + ')' : m.to.join(', ');
      meta.textContent = `${new Date(m.time).toLocaleTimeString('id-ID')} · ${m.from} → ${tujuan}`;
      const b = document.createElement('span');
      b.className = 'badge';
      b.textContent = m.type;
      meta.append(b);

      const t = document.createElement('div');
      t.textContent = m.text;
      d.append(meta, t);
      box.append(d);
    });
  box.scrollTop = box.scrollHeight;
}

// Simpan perubahan kapasitas client
async function saveMax() {
  const r = await api('/admin/api/config', { token, maxClients: $('#max').value });
  if (r.status !== 200) alert(r.data.message);
}

$('#btnLogin').onclick = login;
$('#password').onkeydown = (e) => { if (e.key === 'Enter') login(); };
$('#minus').onclick = () => {
  $('#max').value = Math.max(0, +$('#max').value - 1);
  saveMax();
};
$('#plus').onclick = () => {
  $('#max').value = Math.min(100, +$('#max').value + 1);
  saveMax();
};
$('#save').onclick = saveMax;
$('#filter').onchange = renderMsgs;
