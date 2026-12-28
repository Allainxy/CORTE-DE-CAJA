// El importador de Excel: lee la fecha y el monto de la celda (no como se ven), no duplica,
// no se fía de lo que mande el navegador y al revertir no deja movimientos huérfanos.
const { test } = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');
const XLSX = require('xlsx');
const P = require('../lib/importar');

const BACKEND = path.join(__dirname, '..');
const ADMIN_PASS = 'kbot2026'; // contraseña que pone init-db.js

// ---------- lectura ----------
const serial = (iso) => (Date.parse(iso + 'T00:00:00Z') - Date.UTC(1899, 11, 30)) / 86400000;

// Libro con celdas reales: fechas como número de Excel con formato de fecha, montos con formato
function libro(filas, hojas = {}) {
  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet(filas.map(f => f.map(v => (v && v.fecha) ? serial(v.fecha) : (v && v.monto !== undefined) ? v.monto : v)));
  filas.forEach((f, r) => f.forEach((v, c) => {
    const ref = XLSX.utils.encode_cell({ r, c });
    if (v && v.fecha) ws[ref].z = v.z || 'm/d/yy'; // formato de fecha estándar de Excel
    if (v && v.monto !== undefined) ws[ref].z = v.z || '"$"#,##0';
  }));
  XLSX.utils.book_append_sheet(wb, ws, 'MOVIMIENTOS');
  for (const [nombre, aoa] of Object.entries(hojas)) XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), nombre);
  return XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
}

test('fechas: celdas de Excel, años de dos dígitos y texto; las imposibles se rechazan', () => {
  assert.strictEqual(P.parseFecha(serial('2026-12-05')), '2026-12-05');
  assert.strictEqual(P.parseFecha('15/08/26'), '2026-08-15');
  assert.strictEqual(P.parseFecha('5-8-2026'), '2026-08-05');
  assert.strictEqual(P.parseFecha('15.08.2026'), '2026-08-15');
  assert.strictEqual(P.parseFecha('2026-08-15'), '2026-08-15');
  assert.strictEqual(P.parseFecha('2026/8/5'), '2026-08-05');
  assert.strictEqual(P.parseFecha('2026-08-15 10:30'), '2026-08-15');
  for (const mala of ['31/02/2026', '12/26/2026', '2026-13-01', '15/08', 'ayer', '', '45', 45, 999999, '1/1/1899', '123456'])
    assert.strictEqual(P.parseFecha(mala), null, String(mala));
});

test('montos: formato mexicano y europeo, sin adivinar lo ambiguo', () => {
  assert.strictEqual(P.parseMonto(1500.754), 1500.75);
  for (const [txt, v] of [['1500', 1500], ['1,500', 1500], ['1,500.75', 1500.75], ['$1,500.75', 1500.75], [' $ 1,500.75 MXN ', 1500.75],
    ['1.500,75', 1500.75], ['1500,75', 1500.75], ['1.234.567,89', 1234567.89], ['1,234,567.89', 1234567.89], ['-250.50', -250.5], ['(250.50)', -250.5]])
    assert.strictEqual(P.parseMonto(txt), v, txt);
  for (const mala of ['1.500', '12abc', '1 500', '1,50,0', '', null, '$', NaN, Infinity])
    assert.strictEqual(P.parseMonto(mala), null, String(mala));
});

test('un Excel normal entra completo: fecha y monto salen de la celda, no de cómo se ve', () => {
  const buf = libro([
    ['Fecha', 'Tipo', 'Categoría', 'Monto', 'Concepto'],
    [{ fecha: '2026-08-15' }, 'ingreso', 'VENTAS RUTAS', { monto: 1500.75 }, 'ruta 1'],
    [{ fecha: '2026-12-05', z: 'mm/dd/yyyy' }, 'GASTO', 'MERCANCIA', { monto: 20.5, z: '0' }, ''],
    ['16/08/26', 'GASTO', 'GAS', '1.500,75', ''],
  ]);
  const r = P.parseImportFile(buf, 'x.xlsx');
  assert.deepStrictEqual(r.warnings, []);
  assert.deepStrictEqual(r.movs.map(m => [m.fecha, m.tipo, m.categoria, m.monto]), [
    ['2026-08-15', 'INGRESO', 'VENTAS RUTAS', 1500.75],
    ['2026-12-05', 'GASTO', 'MERCANCIA', 20.5],
    ['2026-08-16', 'GASTO', 'GAS', 1500.75],
  ]);
});

test('CSV: fechas y montos como se escribieron, con BOM o en ANSI', () => {
  const csv = '\uFEFFfecha,tipo,categoria,monto,afecta_saldo\n2026-08-05,GASTO,CAFÉ,"1,500.75",0\n05/08/2026,GASTO,GAS,10,1\n';
  for (const buf of [Buffer.from(csv, 'utf8'), Buffer.from(csv.slice(1), 'latin1')]) {
    const r = P.parseImportFile(buf, 'x.csv');
    assert.deepStrictEqual(r.movs.map(m => [m.fecha, m.categoria, m.monto, m.afecta_saldo]), [
      ['2026-08-05', 'CAFÉ', 1500.75, 0], ['2026-08-05', 'GAS', 10, 1]]);
  }
});

test('lo que no se puede leer se dice; los traspasos del botón no se reimportan', () => {
  const r = P.parseImportFile(libro([
    ['fecha', 'tipo', 'categoria', 'monto'],
    ['31/02/2026', 'GASTO', 'GAS', 10],
    ['1/08/2026', 'OTRO', 'GAS', 10],
    ['1/08/2026', 'GASTO', '', 10],
    ['1/08/2026', 'GASTO', 'GAS', '1.500'],
    ['1/08/2026', 'GASTO', '__TRANSFERENCIA__', 10],
    ['1/08/2026', 'GASTO', 'GAS', 10],
  ]), 'x.xlsx');
  assert.strictEqual(r.movs.length, 1);
  assert.strictEqual(r.omitidas, 5);
  assert.match(r.warnings.join('\n'), /Fila 2: fecha/);
  assert.match(r.warnings.join('\n'), /Fila 5: monto.*1\.500/);
  assert.match(r.warnings.join('\n'), /Fila 6: .*traspaso/i);
  const sinColumnas = P.parseImportFile(libro([['dia', 'importe'], ['1/08/2026', 10]]), 'x.xlsx');
  assert.match(sinColumnas.warnings[0], /faltan las columnas.*fecha.*tipo.*categoria.*monto/i);
});

test('ÁREA y RESPONSABLE son opcionales, se recortan a 80 y la plantilla los trae', () => {
  const r = P.parseImportFile(libro([
    ['fecha', 'tipo', 'categoria', 'monto', 'Área', 'RESPONSABLE'],
    ['1/08/2026', 'GASTO', 'GAS', 10, '  Rutas ', 'x'.repeat(100)],
    ['1/08/2026', 'GASTO', 'GAS', 11, '', ''],
  ]), 'x.xlsx');
  assert.deepStrictEqual(r.movs.map(m => [m.area, m.responsable]), [['Rutas', 'x'.repeat(80)], ['', '']]);
  const sin = P.parseImportFile(libro([['fecha', 'tipo', 'categoria', 'monto'], ['1/08/2026', 'GASTO', 'GAS', 10]]), 'x.xlsx');
  assert.deepStrictEqual(sin.movs.map(m => [m.area, m.responsable]), [['', '']]);

  // La plantilla se arma en el navegador: sus filas tal cual deben entrar al importador
  const vista = fs.readFileSync(path.join(BACKEND, '..', 'import-export-view.jsx'), 'utf8');
  const filas = JSON.parse(vista.match(/aoa_to_sheet\((\[[\s\S]*?\])\);/)[1].replace(/'/g, '"'));
  const plantilla = P.parseImportFile(libro(filas), 'plantilla.xlsx');
  assert.deepStrictEqual(plantilla.warnings, []);
  assert.ok(filas[0].includes('area') && filas[0].includes('responsable'), filas[0].join());
  assert.ok(plantilla.movs[0].area && plantilla.movs[0].responsable);
});

// ---------- servidor real ----------
// Las tablas de ventas no las crea el repo (solo existen en producción) e Inteligencia las
// consulta: se toman las mismas definiciones que usa ventas.test.js
function crearTablasDeVentas(dbFile) {
  const esquema = fs.readFileSync(path.join(__dirname, 'ventas.test.js'), 'utf8').match(/const SCHEMA = `([\s\S]*?)`;/)[1];
  const db = new Database(dbFile);
  esquema.split(';').filter(q => /CREATE TABLE IF NOT EXISTS (ventas\w*|vendedores)\b/.test(q)).forEach(q => db.exec(q));
  db.close();
}
function freePort() {
  return new Promise((res, rej) => { const s = net.createServer(); s.listen(0, () => { const p = s.address().port; s.close(() => res(p)); }); s.on('error', rej); });
}
function startServer(env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(BACKEND, 'server.js')], { cwd: BACKEND, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; if (out.includes('corriendo en')) resolve(child); });
    child.stderr.on('data', (d) => { out += d; });
    child.on('exit', (code) => reject(new Error('el servidor salió antes de arrancar (' + code + '):\n' + out.slice(-1500))));
  });
}

test('servidor: el gerente importa con PIN, sin duplicar, sin crear cuentas; revertir no deja huérfanos', { timeout: 120000 }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kbot-imp-'));
  const env = { DB_FILE: path.join(dir, 'data', 'kbotanas.db'), BACKUP_DIR: path.join(dir, 'backups'), JWT_SECRET: 'imp-' + Math.random().toString(36).slice(2) };
  fs.mkdirSync(path.dirname(env.DB_FILE), { recursive: true });
  const init = spawnSync(process.execPath, [path.join(BACKEND, 'init-db.js')], { env: { ...process.env, ...env }, encoding: 'utf8' });
  assert.strictEqual(init.status, 0, init.stderr);
  crearTablasDeVentas(env.DB_FILE);
  const port = await freePort();
  const srv = await startServer({ ...env, PORT: String(port), KBOT_MIGRATE_ONLY: '' });
  const base = 'http://127.0.0.1:' + port;

  const call = async (tok, method, url, body) => {
    const headers = tok ? { Authorization: 'Bearer ' + tok } : {};
    if (body && !(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body); }
    const r = await fetch(base + url, { method, headers, body });
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  const subir = (tok, buf, nombre = 'movs.xlsx') => { const fd = new FormData(); fd.append('file', new Blob([buf]), nombre); return call(tok, 'POST', '/api/import/preview', fd); };
  const login = async (username, password) => (await call(null, 'POST', '/api/login', { username, password })).body.token;
  const sync = async (tok) => (await call(tok, 'GET', '/api/sync?since=0')).body;
  const vivos = async (tok) => (await sync(tok)).movs.filter(m => !m.deleted);

  try {
    const admin = await login('admin', ADMIN_PASS);
    const nuevo = await call(admin, 'POST', '/api/users', { username: 'geren', nombre: 'Geren', password: 'prueba-local-123', rol: 'gerente' });
    assert.strictEqual(nuevo.status, 200, JSON.stringify(nuevo.body));
    assert.strictEqual((await call(admin, 'POST', `/api/users/${nuevo.body.id}/pin`, { pin: '1234' })).status, 200);
    const gerente = await login('geren', 'prueba-local-123');
    // Una base nueva no trae cuentas
    assert.strictEqual((await call(admin, 'POST', '/api/cajas', { id: 'caja-principal', tipo: 'EFECTIVO', nombre: 'Caja Principal', fecha_inicial: '2026-01-01' })).status, 200);

    const archivo = libro([
      ['fecha', 'tipo', 'categoria', 'monto', 'caja', 'concepto'],
      [{ fecha: '2026-08-15' }, 'INGRESO', 'VENTAS', 1000, 'Caja Principal', 'ruta'],
      [{ fecha: '2026-08-16' }, 'GASTO', 'Pipa', 100, 'caja principal', 'pipa'],
      [{ fecha: '2026-08-16' }, 'GASTO', 'Pipa', 100, 'Caja Principal', 'pipa'],
      [{ fecha: '2026-08-17' }, 'GASTO', 'TRASPASO ENTRE CUENTAS', 40, 'Caja Principal', 'a banco'],
    ]);

    // Vista previa: el servidor se queda con los datos; los traspasos van aparte de ingresos y gastos
    let v = await subir(gerente, archivo);
    assert.strictEqual(v.status, 200, JSON.stringify(v.body));
    assert.strictEqual(v.body.data, undefined);
    assert.ok(v.body.token);
    assert.strictEqual(v.body.stats.movimientos, 4);
    assert.strictEqual(v.body.stats.total_ingresos, 1000);
    assert.strictEqual(v.body.stats.total_gastos, 200);
    assert.strictEqual(v.body.stats.traspaso_sale, 40);
    assert.strictEqual(v.body.bloqueo, null);

    // El gerente necesita PIN; lo que mande de más en el cuerpo no se usa
    let r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token });
    assert.strictEqual(r.status, 400, JSON.stringify(r.body));
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '0000' });
    assert.strictEqual(r.status, 401);
    assert.strictEqual(r.body.code, 'CREDENCIALES');
    r = await call(admin, 'POST', '/api/import/commit', { token: v.body.token });
    assert.strictEqual(r.status, 410, 'la vista previa es de quien la subió');
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234', data: { movs: [{ monto: -999 }] } });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    assert.strictEqual(r.body.movsInsertados, 4, 'dos filas iguales dentro del archivo son dos movimientos');
    const importId = r.body.importId;
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234' });
    assert.strictEqual(r.status, 410, 'no se puede guardar dos veces la misma vista previa');
    r = await call(admin, 'POST', '/api/import/commit', { data: { movs: [{ fecha: 'x', monto: -1 }] } });
    assert.strictEqual(r.status, 410, 'ya no se aceptan datos armados por el navegador');

    let lista = await vivos(admin);
    assert.strictEqual(lista.length, 4);
    assert.ok(lista.every(m => m.caja === 'caja-principal'), 'sin cuenta duplicada por las mayúsculas');

    // Subir otra vez el mismo archivo: avisa y no duplica salvo que se pida
    v = await subir(gerente, archivo);
    assert.ok(v.body.repetidos.archivo, 'reconoce el archivo');
    assert.strictEqual(v.body.repetidos.filas, 4);
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234' });
    assert.strictEqual(r.status, 409, JSON.stringify(r.body));
    assert.strictEqual(r.body.code, 'IMPORT_REPETIDO');
    assert.ok(r.body.archivo, 'la pantalla necesita saber que el archivo ya se subió');
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234', duplicados: 'omitir' });
    assert.strictEqual(r.status, 400, 'no queda nada por importar');
    assert.strictEqual((await vivos(admin)).length, 4);

    // Filas nuevas mezcladas con repetidas: con "omitir" entran solo las nuevas
    const mas = libro([
      ['fecha', 'tipo', 'categoria', 'monto', 'caja', 'concepto'],
      [{ fecha: '2026-08-16' }, 'GASTO', 'Pipa', 100, 'Caja Principal', 'pipa'],
      [{ fecha: '2026-08-18' }, 'GASTO', 'PIPA', 55, 'Caja Principal', 'nuevo'],
    ]);
    v = await subir(gerente, mas);
    assert.strictEqual(v.body.repetidos.filas, 1);
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234', duplicados: 'omitir' });
    assert.strictEqual(r.body.movsInsertados, 1);
    lista = await vivos(admin);
    assert.strictEqual(lista.find(m => m.concepto === 'nuevo').categoria, 'Pipa', 'se usa la categoría que ya existe');

    // Misma fecha, monto, cuenta y concepto con otra categoría: no le quita el lugar
    // a las que sí coinciden, y la lista dice en qué difiere
    const fila = (cat) => [{ fecha: '2026-08-16' }, 'GASTO', cat, 100, 'Caja Principal', 'pipa'];
    const enc = ['fecha', 'tipo', 'categoria', 'monto', 'caja', 'concepto'];
    v = await subir(gerente, libro([enc, fila('Otra cosa'), fila('Pipa'), fila('Pipa')]));
    assert.strictEqual(v.body.repetidos.filas, 2);
    assert.deepStrictEqual(v.body.repetidos.lista.map(x => [x.categoria, x.en_sistema]), [['Pipa', null], ['Pipa', null]]);
    v = await subir(gerente, libro([enc, fila('Otra cosa')]));
    assert.strictEqual(v.body.repetidos.lista[0].en_sistema, 'Pipa');

    // Exportar toda la información es solo del administrador, también en el servidor
    assert.strictEqual((await call(gerente, 'GET', '/api/export?formato=json')).status, 403);
    assert.strictEqual((await call(admin, 'GET', '/api/export?formato=json')).status, 200);

    // Cuentas y grupos nuevos: solo el administrador
    const conCuenta = libro([['fecha', 'tipo', 'categoria', 'monto', 'caja'], [{ fecha: '2026-07-10' }, 'INGRESO', 'VENTAS', 500, 'Banco Nuevo']]);
    v = await subir(gerente, conCuenta);
    assert.match(v.body.bloqueo, /administrador/);
    r = await call(gerente, 'POST', '/api/import/commit', { token: v.body.token, pin: '1234' });
    assert.strictEqual(r.status, 403);

    // La cuenta nueva del admin nace con la fecha de su primer movimiento, así el saldo cuadra
    v = await subir(admin, conCuenta);
    r = await call(admin, 'POST', '/api/import/commit', { token: v.body.token });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const impCuenta = r.body.importId;
    let banco = (await sync(admin)).cajas.find(c => c.nombre === 'Banco Nuevo');
    assert.strictEqual(banco.fecha_inicial, '2026-07-10');
    assert.strictEqual(banco.saldo_actual, 500);

    // Revertir: solo admin; la cuenta con movimientos de otro origen se conserva
    r = await call(gerente, 'POST', '/api/import/revert/' + importId);
    assert.strictEqual(r.status, 403);
    r = await call(admin, 'POST', '/api/movs', { id: 'manual-1', fecha: '2026-07-11', tipo: 'GASTO', categoria: 'VENTAS', monto: 5, caja: banco.id, updated_at: Date.now() });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    r = await call(admin, 'POST', '/api/import/revert/' + impCuenta);
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.conservados.cajas, ['Banco Nuevo']);
    banco = (await sync(admin)).cajas.find(c => c.nombre === 'Banco Nuevo');
    assert.strictEqual(banco.deleted, 0);
    assert.strictEqual((await vivos(admin)).filter(m => m.import_id === impCuenta).length, 0);

    // También se conserva la cuenta que ya usa una orden de compra sin anticipo
    v = await subir(admin, libro([['fecha', 'tipo', 'categoria', 'monto', 'caja'], [{ fecha: '2026-07-12' }, 'GASTO', 'Pipa', 30, 'Caja Compras'], [{ fecha: '2026-07-12' }, 'GASTO', 'Pipa', 31, 'Caja Libre']]));
    r = await call(admin, 'POST', '/api/import/commit', { token: v.body.token });
    assert.strictEqual(r.status, 200, JSON.stringify(r.body));
    const impOrden = r.body.importId;
    const compras = (await sync(admin)).cajas.find(c => c.nombre === 'Caja Compras');
    const directo = new Database(env.DB_FILE);
    directo.prepare("INSERT INTO ordenes_compra (id, fecha, proveedor_nombre, metodo_pago, caja_id, created_at, updated_at) VALUES ('oc-1', '2026-07-13', 'Proveedor', 'EFECTIVO', ?, 1, 1)").run(compras.id);
    directo.close();
    r = await call(admin, 'POST', '/api/import/revert/' + impOrden);
    assert.deepStrictEqual(r.body.conservados.cajas, ['Caja Compras']);
    const cuentas = (await sync(admin)).cajas;
    assert.strictEqual(cuentas.find(c => c.nombre === 'Caja Compras').deleted, 0);
    assert.ok(!cuentas.some(c => c.nombre === 'Caja Libre' && !c.deleted), 'la que nadie usa sí se borra');

    // El historial lo ven admin y gerente
    assert.strictEqual((await call(gerente, 'GET', '/api/import/log')).status, 200);

    // La clasificación del Reporte Financiero llega con la sincronización, y la usa Inteligencia
    assert.strictEqual((await sync(gerente)).finrep_classification, null);
    await call(admin, 'PUT', '/api/settings/finrep_classification', { value: { VENTAS: 'transfer' } });
    assert.deepStrictEqual((await sync(gerente)).finrep_classification, { VENTAS: 'transfer' });
    const intel = (await call(admin, 'GET', '/api/inteligencia/dashboard?desde=2026-08-01&hasta=2026-08-31')).body;
    assert.ok(intel.kpis, JSON.stringify(intel));
    assert.strictEqual(intel.kpis.ingresos, 0, JSON.stringify(intel.kpis));
    assert.strictEqual(intel.kpis.gastos, 255);
    assert.strictEqual(intel.kpis.neto, -255);
    assert.strictEqual(intel.kpis.traspaso_entra, 1000);
    assert.strictEqual(intel.kpis.traspaso_sale, 40);
    assert.strictEqual(intel.kpis.movs_count, (await vivos(admin)).filter(m => m.fecha >= '2026-08-01' && m.fecha <= '2026-08-31').length);
    assert.ok(intel.kpis.movs_count > 3, 'los traspasos cuentan como movimientos');
    assert.strictEqual(intel.serie_diaria.find(d => d.fecha === '2026-08-15').ingresos, 0);
    assert.strictEqual(intel.serie_diaria.find(d => d.fecha === '2026-08-16').gastos, 200);
    assert.strictEqual(intel.por_grupo_ingreso.reduce((s, g) => s + g.total, 0), 0);
    assert.strictEqual(intel.por_grupo_gasto.reduce((s, g) => s + g.total, 0), 255);
  } finally {
    srv.removeAllListeners('exit');
    srv.kill();
  }
});
