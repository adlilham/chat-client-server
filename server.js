const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin123';

// State bersama di memori untuk kedua server
const state = {
  maxClients: 2,              // Kapasitas maksimal client yang ditentukan admin
  clients: new Map(),         // token -> { token, name, res, since }
  waiting: new Map(),         // nama -> waktu terakhir mencoba masuk (ms)
  messages: [],               // Semua riwayat pesan (dipantau admin)
  adminTokens: new Set(),     // Token sesi admin yang valid
  adminStreams: new Set(),    // Koneksi SSE admin yang aktif
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
};

// ---------- Fungsi Bantuan ----------
function json(res, code, obj) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

function readBody(req) {
  return new Promise((resolve) => {
    let d = '';
    req.on('data', (c) => {
      d += c;
      if (d.length > 1e5) req.destroy(); // Batasi ukuran body maksimal ~100KB
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(d || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

function serveStatic(root, reqPath, res) {
  const resolvedRoot = path.resolve(root);
  let p = decodeURIComponent(reqPath);
  if (p === '/' || p === '') p = '/index.html';
  const file = path.resolve(path.join(resolvedRoot, '.' + p));

  // Cegah path traversal agar tidak bisa mengakses file di luar folder public
  if (file !== resolvedRoot && !file.startsWith(resolvedRoot + path.sep)) {
    res.writeHead(403);
    return res.end('Forbidden');
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404);
      return res.end('Not found');
    }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

function openSSE(req, res) {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });
  res.write(':ok\n\n');
  const t = setInterval(() => res.write(':ping\n\n'), 20000);
  req.on('close', () => clearInterval(t));
}

function send(res, event, data) {
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

// ---------- Broadcast & Sinkronisasi ----------
const names = () => [...state.clients.values()].map((c) => c.name);

function waitingList() {
  const now = Date.now();
  // Hapus antrian yang sudah tidak mencoba masuk selama > 8 detik
  for (const [n, t] of state.waiting) {
    if (now - t > 8000) state.waiting.delete(n);
  }
  return [...state.waiting.keys()];
}

function clientsInfo() {
  return [...state.clients.values()].map((c) => ({
    name: c.name,
    online: !!c.res,
    since: c.since,
  }));
}

function pushAdmin() {
  const payload = {
    maxClients: state.maxClients,
    clients: clientsInfo(),
    waiting: waitingList(),
  };
  for (const r of state.adminStreams) send(r, 'clients', payload);
}

function pushAll() {
  const payload = {
    users: names(),
    max: state.maxClients,
    active: state.clients.size,
  };
  for (const c of state.clients.values()) {
    if (c.res) send(c.res, 'users', payload);
  }
  pushAdmin();
}

// Perbarui daftar antrian di admin secara berkala
setInterval(pushAdmin, 3000);

// ---------- SERVER GABUNGAN (1 PORT UNTUK HOSTING PAAS & LOKAL) ----------
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  const p = url.pathname;
  const isAuth = (t) => state.adminTokens.has(t);

  // ----- API ADMIN (/admin/api/*) -----
  if (req.method === 'POST' && p === '/admin/api/login') {
    const b = await readBody(req);
    if (b.password !== ADMIN_PASSWORD) {
      return json(res, 401, { message: 'Password salah' });
    }
    const token = crypto.randomUUID();
    state.adminTokens.add(token);
    return json(res, 200, { token });
  }

  if (req.method === 'GET' && p === '/admin/api/stream') {
    if (!isAuth(url.searchParams.get('token'))) {
      return json(res, 401, { message: 'Tidak diizinkan' });
    }
    openSSE(req, res);
    state.adminStreams.add(res);
    send(res, 'init', {
      maxClients: state.maxClients,
      clients: clientsInfo(),
      waiting: waitingList(),
      messages: state.messages,
    });
    req.on('close', () => state.adminStreams.delete(res));
    return;
  }

  if (req.method === 'POST' && p === '/admin/api/config') {
    const b = await readBody(req);
    if (!isAuth(b.token)) return json(res, 401, { message: 'Tidak diizinkan' });
    const n = parseInt(b.maxClients, 10);
    if (Number.isNaN(n) || n < 0 || n > 100) {
      return json(res, 400, { message: 'Kapasitas harus 0-100' });
    }
    state.maxClients = n;
    pushAll();
    return json(res, 200, { ok: true, maxClients: n });
  }

  if (req.method === 'POST' && p === '/admin/api/kick') {
    const b = await readBody(req);
    if (!isAuth(b.token)) return json(res, 401, { message: 'Tidak diizinkan' });
    for (const c of state.clients.values()) {
      if (c.name === b.name) {
        if (c.res) {
          send(c.res, 'kicked', {});
          c.res.end();
        }
        state.clients.delete(c.token);
        break;
      }
    }
    pushAll();
    return json(res, 200, { ok: true });
  }

  // ----- HALAMAN STATIS ADMIN (/admin dan /admin/*) -----
  if (p === '/admin') {
    res.writeHead(302, { Location: '/admin/' });
    return res.end();
  }
  if (p.startsWith('/admin/')) {
    return serveStatic(path.join(__dirname, 'public', 'admin'), p.slice('/admin'.length), res);
  }

  // ----- API CLIENT (/api/*) -----
  if (req.method === 'POST' && p === '/api/join') {
    const b = await readBody(req);
    const name = String(b.name || '').trim().slice(0, 20);
    if (!name) return json(res, 400, { message: 'Nama wajib diisi' });

    if (names().some((n) => n.toLowerCase() === name.toLowerCase())) {
      return json(res, 409, { message: 'Nama sudah dipakai client lain' });
    }

    if (state.clients.size >= state.maxClients) {
      state.waiting.set(name, Date.now());
      pushAdmin();
      return json(res, 403, {
        error: 'full',
        max: state.maxClients,
        active: state.clients.size,
      });
    }

    state.waiting.delete(name);
    const token = crypto.randomUUID();
    const c = { token, name, res: null, since: Date.now() };
    state.clients.set(token, c);

    // Jika client tidak membuka stream SSE dalam 10 detik, lepaskan slotnya
    setTimeout(() => {
      if (!c.res && state.clients.get(token) === c) {
        state.clients.delete(token);
        pushAll();
      }
    }, 10000);

    return json(res, 200, { token, name });
  }

  if (req.method === 'GET' && p === '/api/stream') {
    const c = state.clients.get(url.searchParams.get('token'));
    if (!c) return json(res, 401, { message: 'Tidak diizinkan' });

    openSSE(req, res);
    c.res = res;

    send(res, 'init', {
      name: c.name,
      max: state.maxClients,
      users: names(),
      history: state.messages.filter((m) => m.from === c.name || m.to.includes(c.name)),
    });
    pushAll();

    req.on('close', () => {
      if (state.clients.get(c.token) === c) {
        state.clients.delete(c.token);
        pushAll();
      }
    });
    return;
  }

  if (req.method === 'POST' && p === '/api/send') {
    const b = await readBody(req);
    const c = state.clients.get(b.token);
    if (!c) return json(res, 401, { message: 'Tidak diizinkan' });

    const text = String(b.text || '').trim().slice(0, 1000);
    if (!text) return json(res, 400, { message: 'Pesan kosong' });

    const activeNames = names();
    let to, type;
    if (b.to === 'ALL') {
      to = activeNames.filter((n) => n !== c.name);
      type = 'SEMUA';
    } else {
      to = [...new Set(Array.isArray(b.to) ? b.to : [])].filter(
        (n) => n !== c.name && activeNames.includes(n)
      );
      type = to.length === 1 ? 'PRIBADI' : 'GRUP';
    }

    if (!to.length) {
      return json(res, 400, { message: 'Pilih minimal 1 penerima yang online' });
    }

    const msg = {
      id: crypto.randomUUID(),
      time: Date.now(),
      from: c.name,
      to,
      type,
      text,
    };

    state.messages.push(msg);
    if (state.messages.length > 5000) state.messages.shift();

    // Kirim pesan hanya ke pengirim dan penerima yang dituju
    for (const cl of state.clients.values()) {
      if (cl.res && (cl.name === msg.from || msg.to.includes(cl.name))) {
        send(cl.res, 'message', msg);
      }
    }
    // Kirim semua pesan ke panel admin
    for (const r of state.adminStreams) send(r, 'message', msg);

    return json(res, 200, { ok: true });
  }

  // ----- HALAMAN STATIS CLIENT (/) -----
  serveStatic(path.join(__dirname, 'public', 'client'), p, res);
});

server.listen(PORT, () => {
  console.log(`Server berjalan : http://localhost:${PORT}`);
  console.log(`Halaman Client  : http://localhost:${PORT}/`);
  console.log(`Halaman Admin   : http://localhost:${PORT}/admin/ (password: ${ADMIN_PASSWORD})`);
});
