// Una contraseña o PIN mal escritos NO son una sesión vencida. El servidor real y el
// api.js real de la app: el error de clave llega con su mensaje y la sesión sigue; un
// token inválido sí cierra la sesión.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { spawn, spawnSync } = require('node:child_process');

const BACKEND = path.join(__dirname, '..');
const ADMIN_PASS = 'kbot2026'; // contraseña que pone init-db.js

function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}

function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(BACKEND, 'server.js')], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('corriendo en')) resolve(child); });
    child.stderr.on('data', (d) => { out += d; });
    child.exited = new Promise(r => child.on('exit', (code) => r(code)));
    child.exited.then((code) => reject(new Error('el servidor salió antes de arrancar (' + code + '):\n' + out.slice(-1500))));
  });
}

// Carga api.js como lo haría el navegador, apuntando al servidor de prueba
function cargarApp(base) {
  const almacen = new Map();
  const eventos = [];
  const window = { fetch, addEventListener() {}, dispatchEvent: (e) => { eventos.push(e.type); return true; } };
  const ctx = {
    window,
    document: { querySelector: () => ({ content: base }) },
    localStorage: { getItem: (k) => almacen.has(k) ? almacen.get(k) : null, setItem: (k, v) => almacen.set(k, String(v)), removeItem: (k) => almacen.delete(k) },
    navigator: { onLine: true },
    fetch: (...a) => window.fetch(...a), // api.js envuelve window.fetch
    Headers, Event, console, setTimeout,
  };
  vm.runInNewContext(fs.readFileSync(path.join(BACKEND, '..', 'api.js'), 'utf8'), ctx);
  return { api: window.KBotAPI, almacen, eventos };
}

test('clave o PIN mal escritos muestran su mensaje y no cierran la sesión', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kbot-cred-'));
  const env = { DB_FILE: path.join(dir, 'data', 'kbotanas.db'), BACKUP_DIR: path.join(dir, 'backups'), JWT_SECRET: 'cred-' + Math.random().toString(36).slice(2) };
  fs.mkdirSync(path.dirname(env.DB_FILE), { recursive: true });
  const init = spawnSync(process.execPath, [path.join(BACKEND, 'init-db.js')], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.strictEqual(init.status, 0, init.stderr);
  const port = await freePort();
  const srv = await startServer({ ...env, PORT: String(port), KBOT_MIGRATE_ONLY: '' });
  const base = 'http://127.0.0.1:' + port;
  try {
    const { api, almacen, eventos } = cargarApp(base);

    await assert.rejects(api.login('admin', 'no-es-esta'), { message: 'Usuario o contraseña incorrectos', status: 401 });
    await assert.rejects(api.login('nadie', 'x'), { message: 'Usuario o contraseña incorrectos' });
    assert.deepStrictEqual(eventos, [], 'un login fallido no es una sesión vencida');

    await api.login('admin', ADMIN_PASS);
    const token = api.token();
    assert.ok(token);

    // PIN mal escrito al borrar: mensaje del PIN y la sesión sigue abierta
    await api.generatePin('u-admin', '1234');
    await assert.rejects(api.deleteMovWithPin('no-existe', '0000'), { message: 'PIN incorrecto. 2 intento(s) restantes.', status: 401 });
    await assert.rejects(api.deleteTransfer('no-existe', '0000'), { message: 'PIN incorrecto. 1 intento(s) restantes.' });
    assert.strictEqual(api.token(), token, 'el PIN equivocado no debe borrar el token');
    assert.deepStrictEqual(eventos, []);

    // Contraseña actual equivocada al cambiar la propia
    const r = await fetch(base + '/api/me/password', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token }, body: JSON.stringify({ passwordActual: 'mala', passwordNueva: 'otra-clave-123' }) });
    assert.strictEqual(r.status, 401);
    assert.strictEqual((await r.json()).code, 'CREDENCIALES');

    // Cuenta desactivada intentando entrar: su mensaje, sin tocar la sesión abierta
    const baja = await api.createUser({ username: 'baja', nombre: 'Baja', password: 'clave-de-baja-1', rol: 'consulta' });
    await api.updateUser(baja.id, { activo: 0 });
    await assert.rejects(api.login('baja', 'clave-de-baja-1'), { message: 'Usuario desactivado. Contacta al administrador.', status: 401 });
    assert.strictEqual(api.token(), token);
    assert.deepStrictEqual(eventos, []);

    // Sesión de verdad inválida: se cierra igual que antes
    almacen.set('kbot_token', 'basura');
    await assert.rejects(api.listUsers(), { message: 'Sesión expirada' });
    assert.strictEqual(api.token(), null);
    assert.deepStrictEqual(eventos, ['kbot-session-expired']);
  } finally {
    srv.kill();
    await srv.exited;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('lo rechazado antes de esta versión se marca, para que no se capture dos veces', () => {
  const { api, almacen } = cargarApp('http://127.0.0.1:1');
  const op = (qid) => ({ qid, method: 'POST', path: '/api/movs', body: { id: qid } });
  // El primero tiene el formato de la versión anterior (sin fid); el segundo es de esta
  almacen.set('kbot_queue_failed', JSON.stringify([{ op: op('viejo'), error: 'x', ts: 1 }, { fid: 'f2', op: op('nuevo'), error: 'x', ts: 2 }]));
  const vistos = () => JSON.parse(JSON.stringify(api.failedGet().map(f => [f.fid, !!f.previo])));
  assert.deepStrictEqual(vistos(), [['viejo', true], ['f2', false]]);
  api.failedAck(['f2']); // al guardar la lista, la marca del viejo no se pierde
  assert.deepStrictEqual(vistos(), [['viejo', true]]);
});
