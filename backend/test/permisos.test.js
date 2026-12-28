// Permisos por rol: la regla (permisos.js) y la guardia montada en el servidor REAL (server.js
// como proceso hijo): quién puede escribir qué, y que ninguna ruta de escritura quede sin sesión.
const { describe, test, before, after } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const http = require('node:http');
const { spawn, spawnSync } = require('node:child_process');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');
const { puede, puedeEditarMov } = require('../../permisos.js');
const crearGuardia = require('../lib/permisos');

// ---------- La regla ----------
test('puede: admin y gerente todo; usuario solo capturar; consulta y desconocidos nada', () => {
  const acciones = ['movimientos', 'arqueos', 'categoria-nueva', 'borrar', 'usuarios', 'lo-que-sea'];
  for (const a of acciones) {
    assert.strictEqual(puede('admin', a), true);
    assert.strictEqual(puede('gerente', a), true);
    assert.strictEqual(puede('usuario', a), ['movimientos', 'arqueos', 'categoria-nueva'].includes(a), a);
    for (const rol of ['consulta', 'auditor', '', undefined, null]) assert.strictEqual(puede(rol, a), false, `${rol} ${a}`);
  }
});

test('puedeEditarMov: usuario solo lo suyo y capturado a mano', () => {
  const yo = { id: 'u1', rol: 'usuario' };
  assert.strictEqual(puedeEditarMov(yo, { user_id: 'u1' }), true);
  assert.strictEqual(puedeEditarMov(yo, { user_id: 'u1', transfer_id: null, cxp_id: null }), true);
  assert.strictEqual(puedeEditarMov(yo, { user_id: 'u2' }), false);
  assert.strictEqual(puedeEditarMov(yo, {}), false);
  assert.strictEqual(puedeEditarMov({ rol: 'usuario' }, {}), false, 'sin id no hay "suyo"');
  for (const campo of ['transfer_id', 'cxp_id', 'orden_id', 'abono_id']) {
    assert.strictEqual(puedeEditarMov(yo, { user_id: 'u1', [campo]: 'x' }), false, campo);
  }
  for (const src of ['manual', '', null, undefined]) assert.strictEqual(puedeEditarMov(yo, { user_id: 'u1', src }), true, String(src));
  for (const src of ['xml', 'import', 'recover', 'venta-detalle', 'nomina', 'transfer']) {
    assert.strictEqual(puedeEditarMov(yo, { user_id: 'u1', src }), false, src);
    assert.strictEqual(puedeEditarMov({ id: 'z', rol: 'gerente' }, { user_id: 'u1', src }), true, src);
  }
  for (const rol of ['admin', 'gerente']) assert.strictEqual(puedeEditarMov({ id: 'z', rol }, { user_id: 'u1', cxp_id: 'x' }), true);
  for (const rol of ['consulta', 'auditor']) assert.strictEqual(puedeEditarMov({ id: 'u1', rol }, { user_id: 'u1' }), false);
  assert.strictEqual(puedeEditarMov(null, { user_id: 'u1' }), false);
});

// ---------- El servidor ----------
const BACKEND = path.join(__dirname, '..');
const SERVER = path.join(BACKEND, 'server.js');
const SECRET = 'permisos-' + Math.random().toString(36).slice(2);
const ROLES = {
  'u-admin': 'admin', 'u-ger': 'gerente', 'u-caja1': 'usuario', 'u-caja2': 'usuario',
  'u-ruta1': 'usuario', 'u-con': 'consulta', 'u-raro': 'auditor',
};
const token = (id) => jwt.sign({ id, username: id, rol: ROLES[id], nombre: id }, SECRET, { expiresIn: '10m' });

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});

// Rutas que server.js registra de verdad: se carga en un proceso aparte que, en vez de abrir
// el puerto, imprime la tabla de Express y sale
function rutasRegistradas(env) {
  const codigo = `
    const express = require('express');
    express.application.listen = function () {
      const rutas = [];
      for (const capa of this._router.stack) {
        if (capa.name === 'router') rutas.push({ sub: true });
        if (!capa.route) continue;
        for (const m of Object.keys(capa.route.methods)) {
          rutas.push({ method: m.toUpperCase(), path: capa.route.path, auth: capa.route.stack.some(s => s.name === 'auth') });
        }
      }
      process.stdout.write('\\nRUTAS=' + JSON.stringify(rutas) + '\\n', () => process.exit(0));
    };
    require(${JSON.stringify(SERVER)});`;
  const r = spawnSync(process.execPath, ['-e', codigo], { cwd: BACKEND, env: { ...process.env, ...env }, encoding: 'utf8' });
  const linea = (r.stdout || '').split('\n').find(l => l.startsWith('RUTAS='));
  assert.ok(linea, 'no se pudo leer la tabla de rutas:\n' + r.stdout + r.stderr);
  return JSON.parse(linea.slice(6));
}

function arranca(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [SERVER], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('corriendo en')) resolve(child); });
    child.stderr.on('data', (d) => { out += d; });
    child.exited = new Promise(r => child.on('exit', r));
    child.exited.then((code) => reject(new Error('el servidor salió antes de arrancar (' + code + '):\n' + out.slice(-1500))));
  });
}

describe('guardia de permisos en el servidor real', () => {
  let dir, srv, port, d, rutas, escrituras;
  let sello = Date.now();

  // como(null, …) = sin sesión
  function como(id, method, p, body) {
    return new Promise((resolve, reject) => {
      const data = body ? JSON.stringify(body) : null;
      const headers = {};
      if (data) { headers['Content-Type'] = 'application/json'; headers['Content-Length'] = Buffer.byteLength(data); }
      if (id) headers.Authorization = 'Bearer ' + token(id);
      const r = http.request({ host: '127.0.0.1', port, path: p, method, headers, agent: false }, (res) => {
        let t = '';
        res.on('data', c => t += c);
        res.on('end', () => { let json = null; try { json = JSON.parse(t); } catch (_) { /* no es JSON */ } resolve({ status: res.statusCode, body: json }); });
      });
      r.setTimeout(30000, () => r.destroy(new Error('timeout ' + p)));
      r.on('error', reject);
      if (data) r.write(data);
      r.end();
    });
  }
  const ok = (r) => assert.strictEqual(r.status, 200, JSON.stringify(r.body));
  const sinPermiso = (r, msg) => {
    assert.strictEqual(r.status, 403, `${msg || ''} ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.code, 'SIN_PERMISO', msg);
    assert.ok(r.body.error);
  };
  const mov = (id, extra) => ({ id, fecha: '2026-09-20', tipo: 'GASTO', categoria: 'GASOLINA', concepto: id, monto: 100,
    metodo: 'EFECTIVO', caja: 'caja-principal', src: 'manual', updated_at: ++sello, ...extra });
  const fila = (id) => d.prepare('SELECT * FROM movs WHERE id = ?').get(id);
  const cambia = (id, col, val) => d.prepare(`UPDATE movs SET ${col} = ? WHERE id = ?`).run(val, id);
  const clave = (r) => `${r.method} ${r.path}`;
  const url = (r) => r.path.replace(/:\w+/g, 'x');

  before(async () => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kbot-permisos-'));
    const dbFile = path.join(dir, 'kbotanas.db');
    const init = spawnSync(process.execPath, [path.join(BACKEND, 'init-db.js')], { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' });
    assert.strictEqual(init.status, 0, init.stderr);
    port = await freePort();
    const env = { DB_FILE: dbFile, BACKUP_DIR: path.join(dir, 'backups'), JWT_SECRET: SECRET, PORT: String(port), KBOT_MIGRATE_ONLY: '' };
    rutas = rutasRegistradas(env);
    escrituras = rutas.filter(r => !r.sub && r.method !== 'GET' && r.path !== '/api/login');
    srv = await arranca(env);
    d = new Database(dbFile);
    const alta = d.prepare('INSERT INTO users (id, username, password, nombre, rol, created_at) VALUES (?, ?, ?, ?, ?, ?)');
    const hash = bcrypt.hashSync('kbot2026', 4);
    for (const id of ['u-ger', 'u-con', 'u-raro']) alta.run(id, id, hash, id, ROLES[id], Date.now());
    for (const id of ['caja-principal', 'caja-b']) {
      ok(await como('u-admin', 'POST', '/api/cajas', { id, nombre: id, tipo: 'EFECTIVO', permite_negativo: true }));
    }
    d.prepare("INSERT INTO user_cajas (user_id, caja_id) VALUES ('u-ruta1', 'caja-b')").run();
  });

  after(async () => {
    if (d) d.close();
    if (srv) { srv.kill(); await srv.exited; }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows */ }
  });

  test('toda ruta de escritura (menos /api/login) pasa por auth', async () => {
    assert.ok(!rutas.some(r => r.sub), 'hay un sub-router: esta prueba tiene que recorrerlo también');
    assert.ok(escrituras.length > 80, 'rutas de escritura leídas: ' + escrituras.length);
    assert.deepStrictEqual(escrituras.filter(r => !r.auth).map(clave), []);
    for (const r of escrituras) {
      const res = await como(null, r.method, url(r), {});
      assert.strictEqual(res.status, 401, 'sin sesión: ' + clave(r));
    }
  });

  test('admin y gerente: la guardia no frena ninguna ruta (deciden los candados de cada una)', () => {
    const guardia = crearGuardia(null, null); // no llega a mirar la BD
    for (const r of escrituras) for (const rol of ['admin', 'gerente']) {
      let paso = false;
      guardia({ method: r.method, route: { path: r.path }, user: { id: 'x', rol } }, null, () => { paso = true; });
      assert.ok(paso, `${rol} ${clave(r)}`);
    }
  });

  test('usuario, consulta y rol desconocido: toda otra escritura responde SIN_PERMISO', async () => {
    const permitidas = {
      'u-caja1': ['POST /api/movs', 'POST /api/arqueos', 'POST /api/cats', 'POST /api/me/password'],
      'u-con': ['POST /api/me/password'],
      'u-raro': [],
    };
    for (const [id, libres] of Object.entries(permitidas)) {
      const existentes = escrituras.map(clave);
      for (const l of libres) assert.ok(existentes.includes(l), 'la ruta permitida ya no existe: ' + l);
      for (const r of escrituras.filter(x => !libres.includes(clave(x)))) {
        sinPermiso(await como(id, r.method, url(r), {}), `${ROLES[id]} ${clave(r)}`);
      }
    }
    for (const id of ['u-con', 'u-raro']) {
      sinPermiso(await como(id, 'POST', '/api/movs', mov('no-' + id)));
      assert.strictEqual(fila('no-' + id), undefined);
    }
    // Express enruta sin distinguir mayúsculas ni la diagonal final: la guardia decide por el patrón
    sinPermiso(await como('u-caja1', 'POST', '/API/MOVS/BULK/', { items: [mov('no-bulk')] }));
    assert.strictEqual(fila('no-bulk'), undefined);
  });

  test('las lecturas no cambian: todos los roles leen', async () => {
    for (const id of Object.keys(ROLES)) {
      for (const p of ['/api/me', '/api/movs', '/api/cajas', '/api/sync?since=0']) ok(await como(id, 'GET', p));
    }
  });

  test('usuario: captura, edita lo suyo y la cola puede reenviar', async () => {
    const alta = mov('mio');
    ok(await como('u-caja1', 'POST', '/api/movs', alta));
    assert.strictEqual(fila('mio').user_id, 'u-caja1');
    let r = await como('u-caja1', 'POST', '/api/movs', alta);
    ok(r);
    assert.strictEqual(r.body.applied, false);
    r = await como('u-caja1', 'POST', '/api/movs', mov('mio', { monto: 150, caja: 'caja-b' }));
    ok(r);
    assert.strictEqual(r.body.applied, true);
    assert.strictEqual(fila('mio').monto, 150);
    // Sin src la ruta pone 'manual'; uno suyo con el src vacío también se puede corregir
    ok(await como('u-caja1', 'POST', '/api/movs', mov('sin-src', { src: undefined })));
    cambia('sin-src', 'src', '');
    ok(await como('u-caja1', 'POST', '/api/movs', mov('sin-src', { src: '', monto: 7 })));
    assert.strictEqual(fila('sin-src').monto, 7);
  });

  test('usuario: de lo suyo solo corrige lo capturado a mano', async () => {
    for (const src of ['xml', 'import', 'recover', 'venta-detalle', 'nomina']) {
      const id = 'origen-' + src;
      ok(await como('u-caja1', 'POST', '/api/movs', mov(id)));
      cambia(id, 'src', src);
      sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov(id, { src, monto: 1 })), src);
      sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov(id, { monto: 1 })), src + ' mandado como manual');
      assert.strictEqual(fila(id).monto, 100);
      assert.strictEqual(fila(id).src, src);
      ok(await como('u-ger', 'POST', '/api/movs', mov(id, { src, monto: 2 })));
      assert.strictEqual(fila(id).monto, 2);
    }
  });

  test('usuario: no toca movimientos ajenos, borrados ni de otro módulo', async () => {
    ok(await como('u-admin', 'POST', '/api/movs', mov('del-admin')));
    ok(await como('u-caja2', 'POST', '/api/movs', mov('de-caja2')));
    for (const id of ['del-admin', 'de-caja2']) {
      sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov(id, { monto: 1 })), id);
      assert.strictEqual(fila(id).monto, 100);
    }
    ok(await como('u-caja1', 'POST', '/api/movs', mov('borrado')));
    cambia('borrado', 'deleted', 1);
    sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov('borrado')));
    assert.strictEqual(fila('borrado').deleted, 1, 'no revive');
    for (const campo of ['transfer_id', 'cxp_id', 'orden_id', 'abono_id']) {
      const id = 'mod-' + campo;
      ok(await como('u-caja1', 'POST', '/api/movs', mov(id)));
      cambia(id, campo, 'x');
      sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov(id, { monto: 1 })), campo);
      assert.strictEqual(fila(id).monto, 100);
    }
  });

  test('usuario: el reintento de algo ya guardado no da 403 aunque un jefe lo haya borrado o movido', async () => {
    const reintento = async (id, body) => {
      const r = await como(id, 'POST', '/api/movs', body);
      ok(r);
      assert.strictEqual(r.body.applied, false, body.id);
    };
    // Un admin lo borró (el borrado sella updated_at)
    const borrado = mov('re-borrado');
    ok(await como('u-caja1', 'POST', '/api/movs', borrado));
    d.prepare("UPDATE movs SET deleted = 1, updated_at = ? WHERE id = 're-borrado'").run(++sello);
    await reintento('u-caja1', borrado);
    assert.strictEqual(fila('re-borrado').deleted, 1, 'no revive');
    // Sin sello la ruta pondría la hora del servidor (sería más nuevo): sigue prohibido
    sinPermiso(await como('u-caja1', 'POST', '/api/movs', { ...borrado, updated_at: undefined }));
    assert.strictEqual(fila('re-borrado').deleted, 1);
    // Un jefe lo movió a una caja que no es del capturista
    const movido = mov('re-movido', { caja: 'caja-b' });
    ok(await como('u-ruta1', 'POST', '/api/movs', movido));
    ok(await como('u-ger', 'POST', '/api/movs', mov('re-movido', { caja: 'caja-principal' })));
    await reintento('u-ruta1', movido);
    assert.strictEqual(fila('re-movido').caja, 'caja-principal');
    // Al capturista le quitaron la caja donde había capturado
    const reasignado = mov('re-reasignado', { caja: 'caja-b' });
    ok(await como('u-caja2', 'POST', '/api/movs', reasignado));
    d.prepare("INSERT INTO user_cajas (user_id, caja_id) VALUES ('u-caja2', 'caja-principal')").run();
    try { await reintento('u-caja2', reasignado); } finally { d.prepare("DELETE FROM user_cajas WHERE user_id = 'u-caja2'").run(); }
  });

  test('usuario: no puede mandar traspaso ni hacerse pasar por otro módulo', async () => {
    for (const extra of [{ transfer_id: 't-1' }, { caja_destino: 'caja-b' }, { categoria: '__TRANSFERENCIA__' }, { categoria: '__transferencia__' }, { src: 'venta-detalle' }, { src: 'transfer' }, { caja: { id: 'caja-b' } }]) {
      sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov('falso', extra)), JSON.stringify(extra));
    }
    sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov(12345)), 'id que no es texto');
    assert.strictEqual(fila('falso'), undefined);
    ok(await como('u-caja1', 'POST', '/api/movs', mov('src-fijo')));
    sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov('src-fijo', { src: 'venta-detalle' })));
    sinPermiso(await como('u-caja1', 'POST', '/api/movs', mov('src-fijo', { categoria: '__TRANSFERENCIA__' })));
    assert.strictEqual(fila('src-fijo').src, 'manual');
    assert.strictEqual(fila('src-fijo').categoria, 'GASOLINA');
    // Datos incompletos siguen siendo 400 de la ruta
    assert.strictEqual((await como('u-caja1', 'POST', '/api/movs', {})).status, 400);
  });

  test('usuario con cajas asignadas: solo en las suyas, ni traer movimientos de otra', async () => {
    sinPermiso(await como('u-ruta1', 'POST', '/api/movs', mov('ruta-ajena')));
    sinPermiso(await como('u-ruta1', 'POST', '/api/movs', mov('ruta-default', { caja: undefined })));
    ok(await como('u-ruta1', 'POST', '/api/movs', mov('ruta-ok', { caja: 'caja-b' })));
    cambia('ruta-ok', 'caja', 'caja-principal'); // un jefe lo movió a otra caja
    sinPermiso(await como('u-ruta1', 'POST', '/api/movs', mov('ruta-ok', { caja: 'caja-b' })));
    assert.strictEqual(fila('ruta-ok').caja, 'caja-principal');
  });

  test('admin y gerente siguen igual, con los candados propios de cada ruta', async () => {
    ok(await como('u-ger', 'POST', '/api/movs', mov('mio', { monto: 175 })));
    assert.strictEqual(fila('mio').monto, 175);
    assert.strictEqual(fila('mio').user_id, 'u-caja1', 'el dueño no cambia al editar un jefe');
    ok(await como('u-ger', 'POST', '/api/movs/bulk', { items: [mov('xml-1', { src: 'xml' })] }));
    ok(await como('u-ger', 'POST', '/api/transferencia', { cajaOrigen: 'caja-principal', cajaDestino: 'caja-b', monto: 1, transfer_id: 't-ger' }));
    const r = await como('u-ger', 'POST', '/api/cajas', { id: 'caja-c', nombre: 'C', tipo: 'EFECTIVO' });
    assert.strictEqual(r.status, 403);
    assert.strictEqual(r.body.code, undefined, 'es el "Solo admin" de la ruta, no la guardia');
  });

  test('categorías: usuario da de alta y reenvía; no cambia ni revive', async () => {
    // Como la manda capture.jsx
    const cat = { id: 'c-nueva', tipo: 'GASTO', nombre: 'CASETAS', color: '#FF6B35', icon: '📌', group_id: 'grp-1' };
    ok(await como('u-caja1', 'POST', '/api/cats', cat));
    ok(await como('u-caja1', 'POST', '/api/cats', cat));
    const filaCat = () => d.prepare("SELECT * FROM cats WHERE id = 'c-nueva'").get();
    const antes = filaCat();
    for (const cambio of [{ nombre: 'OTRA' }, { tipo: 'INGRESO' }]) {
      sinPermiso(await como('u-caja1', 'POST', '/api/cats', { ...cat, ...cambio }), JSON.stringify(cambio));
    }
    // Reintento del alta cuando un jefe ya le cambió color, icono o grupo: ok sin escribir
    for (const cambio of [{ color: '#000' }, { icon: 'x' }, { group_id: null }]) {
      ok(await como('u-caja1', 'POST', '/api/cats', { ...cat, ...cambio }));
    }
    assert.deepStrictEqual(filaCat(), antes);
    // Sin color ni grupo: la ruta guarda '' y NULL, y el reenvío sigue siendo idéntico
    const simple = { id: 'c-simple', tipo: 'GASTO', nombre: 'HIELO' };
    ok(await como('u-caja1', 'POST', '/api/cats', simple));
    ok(await como('u-caja1', 'POST', '/api/cats', simple));
    ok(await como('u-admin', 'DELETE', '/api/cats/c-nueva'));
    ok(await como('u-caja1', 'POST', '/api/cats', cat));
    assert.strictEqual(filaCat().deleted, 1, 'no revive');
    ok(await como('u-ger', 'POST', '/api/cats', { ...cat, nombre: 'PEAJES' }));
  });

  test('categorías: un alta de usuario no puede repetir el nombre de una viva', async () => {
    const alta = (id, tipo, nombre) => como('u-caja1', 'POST', '/api/cats', { id, tipo, nombre, group_id: 'grp-prestamos' });
    // Cambiaría cómo cuentan los movimientos ya capturados (clasifica.js busca por nombre)
    sinPermiso(await alta('c-dup1', 'GASTO', 'GASOLINA'));
    sinPermiso(await alta('c-dup2', 'GASTO', ' gasolina '));
    sinPermiso(await alta('c-dup3', 'GASTO', 'OTROS INGRESOS'), 'el de gasto manda sobre el de ingreso');
    assert.strictEqual(d.prepare("SELECT COUNT(*) AS n FROM cats WHERE id LIKE 'c-dup%'").get().n, 0);
    // Un INGRESO con nombre de GASTO no le gana a este: no cambia nada
    ok(await alta('c-ing', 'INGRESO', 'GASOLINA'));
    // Una borrada no cuenta
    ok(await alta('c-h1', 'GASTO', 'HOSPEDAJE'));
    ok(await como('u-admin', 'DELETE', '/api/cats/c-h1'));
    ok(await alta('c-h2', 'GASTO', 'HOSPEDAJE'));
    // Los jefes siguen igual
    ok(await como('u-ger', 'POST', '/api/cats', { id: 'c-ger', tipo: 'GASTO', nombre: 'GASOLINA' }));
  });

  test('arqueos: usuario sí (en sus cajas), consulta no', async () => {
    const arqueo = { caja_id: 'caja-principal', saldo_sistema: 10, saldo_fisico: 10 };
    ok(await como('u-caja1', 'POST', '/api/arqueos', arqueo));
    const r = await como('u-ruta1', 'POST', '/api/arqueos', arqueo);
    assert.strictEqual(r.status, 403, 'caja no asignada: lo frena la ruta');
    ok(await como('u-ruta1', 'POST', '/api/arqueos', { ...arqueo, caja_id: 'caja-b' }));
    sinPermiso(await como('u-con', 'POST', '/api/arqueos', arqueo));
  });

  test('contraseña propia: usuario y consulta sí; un rol desconocido no', async () => {
    const cambio = { passwordActual: 'kbot2026', passwordNueva: 'otra-clave-1' };
    ok(await como('u-caja2', 'POST', '/api/me/password', cambio));
    ok(await como('u-con', 'POST', '/api/me/password', cambio));
    sinPermiso(await como('u-raro', 'POST', '/api/me/password', cambio));
  });

  test('el rol sale de la BD: al pasar a consulta deja de escribir con el mismo token', async () => {
    d.prepare("UPDATE users SET rol = 'consulta' WHERE id = 'u-caja2'").run();
    sinPermiso(await como('u-caja2', 'POST', '/api/movs', mov('ya-no')));
    d.prepare("UPDATE users SET rol = 'usuario' WHERE id = 'u-caja2'").run();
  });

  test('si la guardia falla responde 500, no 401 (no cierra la sesión)', async () => {
    d.exec('ALTER TABLE user_cajas RENAME TO user_cajas_x');
    try {
      const r = await como('u-caja1', 'POST', '/api/movs', mov('falla'));
      assert.strictEqual(r.status, 500, JSON.stringify(r.body));
    } finally { d.exec('ALTER TABLE user_cajas_x RENAME TO user_cajas'); }
    assert.strictEqual(fila('falla'), undefined);
  });
});
