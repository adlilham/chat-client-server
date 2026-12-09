const $ = (s) => document.querySelector(s);
let token, me, users = [], selected = new Set(), retryTimer;

// Helper untuk memanggil API POST JSON
async function api(url, data) {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  });
  return { status: r.status, data: await r.json().catch(() => ({})) };
}

// Proses masuk client ke server
async function join() {
  const name = $('#name').value.trim();
  if (!name) return;
  clearTimeout(retryTimer);

  const r = await api('/api/join', { name });
  if (r.status === 200) {
    token = r.data.token;
    me = r.data.name;
    connect();
  } else if (r.status === 403) {
    $('#loginMsg').textContent = `Server penuh (${r.data.active}/${r.data.max}). Menunggu admin menambah kapasitas...`;
    // Coba ulang otomatis setiap 3 detik sampai kapasitas tersedia
    retryTimer = setTimeout(join, 3000);
  } else {
    $('#loginMsg').textContent = r.data.message || 'Gagal masuk';
  }
}

// Buka koneksi SSE untuk menerima pembaruan real-time
function connect() {
  const es = new EventSource('/api/stream?token=' + encodeURIComponent(token));

  es.addEventListener('init', (e) => {
    const d = JSON.parse(e.data);
    $('#login').hidden = true;
    $('#app').hidden = false;
    $('#me').textContent = d.name;
    $('#msgs').innerHTML = '';
    d.history.forEach(addMsg);
    setUsers(d.users, d.max);
  });

  es.addEventListener('users', (e) => {
    const d = JSON.parse(e.data);
    setUsers(d.users, d.max, d.active);
  });

  es.addEventListener('message', (e) => addMsg(JSON.parse(e.data)));

  es.addEventListener('kicked', () => {
    es.close();
    alert('Anda dikeluarkan oleh admin.');
    location.reload();
  });

  es.onerror = () => {
    $('#info').textContent = 'Koneksi terputus...';
  };
}

// Perbarui daftar client online di sidebar
function setUsers(list, max) {
  users = list.filter((n) => n !== me);
  selected = new Set([...selected].filter((n) => users.includes(n)));
  $('#info').textContent = `Online: ${list.length}/${max}`;

  const box = $('#users');
  box.innerHTML = '';
  users.forEach((n) => {
    const l = document.createElement('label');
    l.className = 'chk';
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = selected.has(n);
    c.onchange = () => {
      c.checked ? selected.add(n) : selected.delete(n);
      updateTarget();
    };
    l.append(c, ' ' + n);
    box.append(l);
  });
  updateTarget();
}

// Perbarui teks indikator tujuan pesan
function updateTarget() {
  const t = $('#target');
  if ($('#chkAll').checked) t.textContent = 'Tujuan: SEMUA client';
  else if (selected.size === 0) t.textContent = 'Pilih penerima di sebelah kiri';
  else if (selected.size === 1) t.textContent = 'Pribadi ke: ' + [...selected][0];
  else t.textContent = 'Grup ke: ' + [...selected].join(', ');
}

// Tampilkan pesan baru dengan textContent agar aman dari XSS
function addMsg(m) {
  const d = document.createElement('div');
  d.className = 'msg' + (m.from === me ? ' mine' : '');

  const meta = document.createElement('div');
  meta.className = 'meta';
  const tujuan = m.type === 'SEMUA' ? 'semua' : m.to.join(', ');
  meta.textContent = `${m.from} → ${tujuan} · ${new Date(m.time).toLocaleTimeString('id-ID')} `;

  const b = document.createElement('span');
  b.className = 'badge ' + m.type;
  b.textContent = m.type;
  meta.append(b);

  const t = document.createElement('div');
  t.textContent = m.text;

  d.append(meta, t);
  $('#msgs').append(d);
  $('#msgs').scrollTop = $('#msgs').scrollHeight;
}

// Kirim pesan ke server
async function sendMsg() {
  const text = $('#text').value.trim();
  if (!text) return;
  const to = $('#chkAll').checked ? 'ALL' : [...selected];
  const r = await api('/api/send', { token, to, text });
  if (r.status === 200) {
    $('#text').value = '';
  } else {
    alert(r.data.message || 'Gagal mengirim');
  }
}

$('#btnJoin').onclick = join;
$('#name').onkeydown = (e) => { if (e.key === 'Enter') join(); };
$('#btnSend').onclick = sendMsg;
$('#text').onkeydown = (e) => { if (e.key === 'Enter') sendMsg(); };
$('#chkAll').onchange = updateTarget;
