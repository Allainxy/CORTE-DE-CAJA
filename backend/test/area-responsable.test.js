// ÁREA y RESPONSABLE de la Hoja de caja en el servidor REAL: migración sobre datos que ya
// existen, guardado, sync, export, importación y restauración de un respaldo sin las columnas.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const vm = require('node:vm');
const { spawn, spawnSync } = require('node:child_process');
const jwt = require('jsonwebtoken');
const Database = require('better-sqlite3');
const XLSX = require('xlsx');

const BACKEND = path.join(__dirname, '..');
const SECRET = 'area-' + Math.random().toString(36).slice(2);
const ADMIN_PASS = 'kbot2026'; // contraseña que pone init-db.js

const freePort = () => new Promise((res, rej) => {
  const s = net.createServer();
  s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); });
  s.on('error', rej);
});

function arranca(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(BACKEND, 'server.js')], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('corriendo en')) resolve(child); });
    child.stderr.on('data', (d) => { out += d; });
    child.exited = new Promise(r => child.on('exit', r));
    child.exited.then((code) => reject(new Error('el servidor salió antes de arrancar (' + code + '):\n' + out.slice(-1500))));
  });
}

const columnas = (file) => {
  const d = new Database(file, { fileMustExist: true });
  try { return d.prepare('PRAGMA table_info(movs)').all().map(c => c.name); } finally { d.close(); }
};

// El guardado de la app (saveMov de app.jsx, tal como está escrito)
test('saveMov: una copia local vieja no borra lo que llenó otra persona', async () => {
  const fuente = fs.readFileSync(path.join(BACKEND, '..', 'app.jsx'), 'utf8')
    .match(/const saveMov = async \(mov\) => \{[\s\S]*?\r?\n  \};/)[0];
  const guardar = async (previo, cambios) => {
    let enviado, local;
    const saveMov = vm.runInNewContext(fuente + '\nsaveMov;', {
      user: { id: 'u1', nombre: 'Persona Uno' }, movs: previo ? [previo] : [], setMovs() {}, setEditing() {},
      KBotAPI: { enabled: () => true, token: () => 't', syncMov: (m) => { enviado = JSON.parse(JSON.stringify(m)); } },
      KBotDB: { put: async (_, m) => { local = m; } },
    });
    await saveMov({ id: 'm1', monto: 1, ...cambios });
    return { envio: [enviado.area, enviado.responsable], local: [local.area, local.responsable] };
  };
  const previo = { id: 'm1', user_id: 'u1', area: 'Rutas', responsable: 'Persona Dos' };
  const nada = [undefined, undefined];
  const guardado = ['Rutas', 'Persona Dos'];
  // El modal no los manda; la Hoja los manda tal cual estaban: en los dos casos no van al servidor
  assert.deepStrictEqual(await guardar(previo, {}), { envio: nada, local: guardado });
  assert.deepStrictEqual(await guardar(previo, { area: 'Rutas', responsable: 'Persona Dos' }), { envio: nada, local: guardado });
  assert.deepStrictEqual(await guardar({ ...previo, area: '', responsable: undefined }, { area: '', responsable: '' }), { envio: nada, local: ['', ''] });
  // Cambiar o vaciar a propósito sí va
  assert.deepStrictEqual((await guardar(previo, { area: 'Bodega', responsable: 'Persona Dos' })).envio, ['Bodega', undefined]);
  assert.deepStrictEqual((await guardar(previo, { area: '', responsable: '' })).envio, ['', '']);
  // Un alta manda todo
  assert.deepStrictEqual((await guardar(null, { area: 'Rutas', responsable: 'Persona Dos' })).envio, guardado);
});

test('área y responsable: migración, guardado, export, importación y respaldo anterior', { timeout: 180000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kbot-area-'));
  const dbFile = path.join(dir, 'data', 'kbotanas.db');
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const init = spawnSync(process.execPath, [path.join(BACKEND, 'init-db.js')], { env: { ...process.env, DB_FILE: dbFile }, encoding: 'utf8' });
  assert.strictEqual(init.status, 0, init.stderr);
  assert.ok(!columnas(dbFile).includes('area'), 'la BD de partida es de antes de las columnas');
  let d = new Database(dbFile);
  d.prepare("INSERT INTO movs (id, fecha, tipo, categoria, concepto, monto, updated_at) VALUES ('viejo', '2026-09-01', 'GASTO', 'LUZ', 'viejo', 10, 1)").run();
  d.close();

  const port = await freePort();
  const env = { DB_FILE: dbFile, BACKUP_DIR: path.join(dir, 'backups'), JWT_SECRET: SECRET, PORT: String(port), KBOT_MIGRATE_ONLY: '' };
  const token = jwt.sign({ id: 'u-admin', username: 'admin', rol: 'admin', nombre: 'Administrador' }, SECRET, { expiresIn: '10m' });
  let srv = await arranca(env);

  let epoch = null;
  const pide = async (method, url, body) => {
    const headers = { Authorization: 'Bearer ' + token };
    if (epoch) headers['X-DB-Epoch'] = epoch;
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { ...headers, Connection: 'close' }, body });
    const buf = Buffer.from(await r.arrayBuffer());
    let json = null;
    if ((r.headers.get('content-type') || '').includes('json')) { try { json = JSON.parse(buf.toString()); } catch (_) { /* no es JSON */ } }
    return { status: r.status, body: json, raw: buf };
  };
  const ok = async (method, url, body) => {
    const r = await pide(method, url, body);
    assert.strictEqual(r.status, 200, `${method} ${url} ${JSON.stringify(r.body)}`);
    return r;
  };

  let sello = Date.now();
  const mov = (id, extra) => ({ id, fecha: '2026-09-20', tipo: 'GASTO', categoria: 'GASOLINA', concepto: id, monto: 100,
    caja: 'caja-principal', src: 'manual', updated_at: ++sello, ...extra });
  const enSync = async (id) => (await ok('GET', '/api/sync?since=0')).body.movs.find(m => m.id === id);
  const par = (m) => [m.area, m.responsable];

  try {
    // Lo que ya existía queda con las columnas vacías
    assert.deepStrictEqual(par(await enSync('viejo')), ['', '']);
    await ok('POST', '/api/cajas', { id: 'caja-principal', tipo: 'EFECTIVO', nombre: 'Caja Principal', fecha_inicial: '2026-01-01', permite_negativo: true });

    // Guardar: recortado y máximo 80
    await ok('POST', '/api/movs', mov('a', { area: '  Rutas  ', responsable: ' ' + 'x'.repeat(100) }));
    assert.deepStrictEqual(par(await enSync('a')), ['Rutas', 'x'.repeat(80)]);
    await ok('POST', '/api/movs', mov('sin', {}));
    assert.deepStrictEqual(par(await enSync('sin')), ['', '']);

    // Sin los campos (versiones viejas, otras pantallas) o con null: se conserva lo guardado
    await ok('POST', '/api/movs', mov('a', { monto: 150 }));
    await ok('POST', '/api/movs', mov('a', { monto: 175, area: null, responsable: null }));
    let a = await enSync('a');
    assert.strictEqual(a.monto, 175);
    assert.deepStrictEqual(par(a), ['Rutas', 'x'.repeat(80)]);
    // Uno solo: cambia ese y el otro se queda; vacío sí borra
    await ok('POST', '/api/movs', mov('a', { responsable: 'Persona Uno' }));
    assert.deepStrictEqual(par(await enSync('a')), ['Rutas', 'Persona Uno']);
    await ok('POST', '/api/movs', mov('a', { area: '' }));
    assert.deepStrictEqual(par(await enSync('a')), ['', 'Persona Uno']);
    await ok('POST', '/api/movs', mov('a', { area: 'Bodega' }));
    // Una versión más vieja no los pisa
    await ok('POST', '/api/movs', mov('a', { area: 'Vieja', updated_at: 5 }));
    assert.deepStrictEqual(par(await enSync('a')), ['Bodega', 'Persona Uno']);

    // Reenvío por la ruta de XML y cambio de nombre de la categoría: no los tocan
    await ok('POST', '/api/movs/bulk', { items: [mov('a', { src: 'xml' })] });
    await ok('POST', '/api/cats', { id: 'c-gas', tipo: 'GASTO', nombre: 'GASOLINA' });
    await ok('PUT', '/api/cats/c-gas', { nombre: 'COMBUSTIBLE', cascadeRename: true });
    a = await enSync('a');
    assert.strictEqual(a.categoria, 'COMBUSTIBLE');
    assert.deepStrictEqual(par(a), ['Bodega', 'Persona Uno']);
    assert.deepStrictEqual(par((await ok('GET', '/api/movs')).body.movs.find(m => m.id === 'a')), ['Bodega', 'Persona Uno']);

    // Importar con las columnas ÁREA y RESPONSABLE, y revertir: lo demás se queda como estaba
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
      ['fecha', 'tipo', 'categoria', 'monto', 'concepto', 'ÁREA', 'Responsable'],
      ['15/09/2026', 'GASTO', 'COMBUSTIBLE', 25, 'importado', ' Reparto ', 'Persona Dos'],
    ]), 'MOVIMIENTOS');
    const fd = new FormData();
    fd.append('file', new Blob([XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' })]), 'movs.xlsx');
    const vista = await ok('POST', '/api/import/preview', fd);
    const importId = (await ok('POST', '/api/import/commit', { token: vista.body.token })).body.importId;
    let importado = (await ok('GET', '/api/sync?since=0')).body.movs.find(m => m.concepto === 'importado');
    assert.deepStrictEqual(par(importado), ['Reparto', 'Persona Dos']);

    // Exportar en los tres formatos
    const json = (await ok('GET', '/api/export?formato=json')).body.movs.find(m => m.concepto === 'importado');
    assert.deepStrictEqual(par(json), ['Reparto', 'Persona Dos']);
    const csv = (await ok('GET', '/api/export?formato=csv')).raw.toString('utf8').split('\n');
    assert.match(csv[0], /,area,responsable$/);
    assert.ok(csv.some(l => /,importado,.*,Reparto,Persona Dos$/.test(l)), csv.join('\n'));
    const libro = XLSX.read((await ok('GET', '/api/export?formato=xlsx')).raw, { type: 'buffer' });
    const fila = XLSX.utils.sheet_to_json(libro.Sheets.MOVIMIENTOS).find(x => x.concepto === 'importado');
    assert.deepStrictEqual(par(fila), ['Reparto', 'Persona Dos']);

    await ok('POST', '/api/import/revert/' + importId);
    importado = (await ok('GET', '/api/sync?since=0')).body.movs.find(m => m.concepto === 'importado');
    assert.strictEqual(importado.deleted, 1);
    assert.deepStrictEqual(par(importado), ['Reparto', 'Persona Dos']);
    assert.deepStrictEqual(par(await enSync('a')), ['Bodega', 'Persona Uno']);

    // Respaldo anterior a las columnas: el de ahora, sin ellas
    const viejo = path.join(dir, 'respaldo-viejo.db');
    fs.writeFileSync(viejo, (await ok('GET', '/api/backup/full-db')).raw);
    d = new Database(viejo);
    d.exec('ALTER TABLE movs DROP COLUMN area; ALTER TABLE movs DROP COLUMN responsable');
    d.close();
    assert.ok(!columnas(viejo).includes('area'));

    const analisis = await ok('POST', '/api/backup/restore-full/inspect', { db_base64: fs.readFileSync(viejo).toString('base64') });
    await ok('POST', '/api/backup/restore-full', { staging_id: analisis.body.staging_id, confirmation_token: 'RESTAURAR', password: ADMIN_PASS });
    assert.strictEqual(await srv.exited, 0, 'sale para que pm2 reinicie');
    srv = await arranca(env);
    assert.strictEqual((await ok('GET', '/api/backup/restore-status')).body.last.accion, 'RESTORE_FULL_APPLIED');
    for (const col of ['area', 'responsable']) assert.ok(columnas(dbFile).includes(col), col);
    assert.deepStrictEqual(par(await enSync('a')), ['', ''], 'el respaldo no los traía');
    assert.strictEqual((await enSync('a')).monto, 100);
    epoch = (await ok('GET', '/api/epoch')).body.epoch;
    await ok('POST', '/api/movs', mov('despues', { area: 'Rutas', responsable: 'Persona Uno' }));
    assert.deepStrictEqual(par(await enSync('despues')), ['Rutas', 'Persona Uno']);
  } finally {
    srv.kill();
    await srv.exited;
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch (_) { /* Windows */ }
  }
});
