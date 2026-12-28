// ============================================================================
// routes/importar.js — Importar movimientos desde Excel/CSV.
// La vista previa se queda en el servidor y el guardado usa esa copia: el
// navegador solo manda el folio. Importan admin y gerente (gerente con PIN);
// crear cuentas o grupos y revertir es solo de admin.
//   opts: { requireAuth, requirePin, requireAdmin, requireRole, audit, newId }
// Rutas: /api/import/{preview,commit,revert/:id,log}
// ============================================================================
const crypto = require('crypto');
const multer = require('multer');
const { parseImportFile } = require('../lib/importar');
const { detectorDeBD, totales } = require('../lib/clasificacion');

const VIGENCIA_MS = 30 * 60 * 1000;
const MAX_PENDIENTES = 3; // vistas previas en memoria a la vez

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 25 * 1024 * 1024 }, // 25 MB
  fileFilter: (_req, file, cb) => {
    if (/\.(xlsx|xls|csv)$/i.test(file.originalname || '')) return cb(null, true);
    cb(new Error('Tipo de archivo no permitido. Solo se aceptan .xlsx, .xls o .csv'));
  }
});

const may = (s) => String(s || '').trim().toUpperCase();
const hoyMexico = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());

module.exports = function mountImportar(app, db, opts) {
  const { requireAuth: auth, requirePin, requireAdmin, requireRole, audit, newId } = opts;
  const puedeImportar = requireRole(['admin', 'gerente']);
  const pendientes = new Map(); // folio -> vista previa

  if (!db.prepare('PRAGMA table_info(import_log)').all().some(c => c.name === 'file_hash')) {
    db.exec('ALTER TABLE import_log ADD COLUMN file_hash TEXT');
  }

  // Qué se va a crear y con qué nombres quedan los movimientos (los que ya existen
  // conservan su escritura). No modifica lo que se leyó del archivo.
  function planear(parsed) {
    const catsDB = new Map(db.prepare('SELECT nombre, tipo FROM cats WHERE deleted = 0').all().map(c => [`${c.tipo}|${may(c.nombre)}`, c]));
    const cajasDB = new Map(db.prepare('SELECT id, nombre, fecha_inicial, archivada FROM cajas WHERE deleted = 0').all().map(c => [may(c.nombre), c]));
    const gruposDB = new Set(db.prepare('SELECT nombre, tipo FROM groups WHERE deleted = 0').all().map(g => `${g.tipo}|${may(g.nombre)}`));

    const newGroups = new Map();
    const agregarGrupo = (nombre, tipo, orden) => {
      const k = `${tipo}|${may(nombre)}`;
      if (nombre && !gruposDB.has(k) && !newGroups.has(k)) newGroups.set(k, { nombre, tipo, orden: orden || 0 });
    };
    parsed.groups.forEach(g => agregarGrupo(g.nombre, g.tipo, g.orden));

    const newCats = new Map();
    const categoria = (nombre, tipo, grupo, def) => {
      const k = `${tipo}|${may(nombre)}`;
      const existe = catsDB.get(k) || newCats.get(k);
      if (existe) return existe.nombre;
      const nueva = def || parsed.cats.find(c => c.tipo === tipo && may(c.nombre) === may(nombre))
        || { nombre, tipo, icon: '📌', color: '#6B7280', grupo };
      newCats.set(k, nueva);
      agregarGrupo(nueva.grupo, tipo);
      return nueva.nombre;
    };

    const newCajas = new Map();
    const caja = (nombre) => {
      const k = may(nombre);
      const existe = cajasDB.get(k) || newCajas.get(k);
      if (existe) return existe.nombre;
      const def = parsed.cajas.find(c => may(c.nombre) === k);
      const nueva = def ? { ...def } : { nombre, tipo: 'EFECTIVO', saldo_inicial: 0, fecha_inicial: null, permite_negativo: 1 };
      newCajas.set(k, nueva);
      return nueva.nombre;
    };

    const movs = parsed.movs.map(m => {
      agregarGrupo(m.grupo, m.tipo);
      return { ...m, categoria: categoria(m.categoria, m.tipo, m.grupo), caja: caja(m.caja) };
    });
    parsed.cats.forEach(c => categoria(c.nombre, c.tipo, c.grupo, c));
    parsed.cajas.forEach(c => caja(c.nombre));

    // Una cuenta nueva sin fecha inicial arranca en su primer movimiento: si no, lo
    // importado quedaría antes de la fecha inicial y no contaría en el saldo.
    for (const c of newCajas.values()) {
      if (c.fecha_inicial) continue;
      const fechas = movs.filter(m => may(m.caja) === may(c.nombre)).map(m => m.fecha).sort();
      c.fecha_inicial = fechas[0] || hoyMexico();
    }

    const avisos = [];
    for (const c of [...cajasDB.values(), ...newCajas.values()]) {
      const suyos = movs.filter(m => may(m.caja) === may(c.nombre));
      if (!suyos.length) continue;
      const antes = c.fecha_inicial ? suyos.filter(m => m.fecha < c.fecha_inicial).length : 0;
      if (antes) avisos.push(`${antes} movimiento(s) de «${c.nombre}» son anteriores a su fecha inicial (${c.fecha_inicial}): no cambiarán su saldo.`);
      if (c.archivada) avisos.push(`La cuenta «${c.nombre}» está archivada: sus movimientos no aparecerán en los saldos.`);
    }

    return { movs, newCats: [...newCats.values()], newCajas: [...newCajas.values()], newGroups: [...newGroups.values()], avisos };
  }

  // Por cada fila que ya existe (misma fecha, tipo, monto, cuenta y concepto): la
  // categoría que tiene en el sistema; null si es nueva. Dos filas iguales solo
  // cuentan como repetidas si ya hay dos guardadas. Primero se emparejan las de la
  // misma categoría, para que una distinta no le quite el lugar a la que sí es.
  function marcarRepetidos(movs) {
    if (!movs.length) return [];
    const fechas = movs.map(m => m.fecha).sort();
    const clave = (m, caja) => [m.fecha, m.tipo, Math.round(m.monto * 100), may(caja), may(m.concepto || m.categoria)].join('|');
    const hay = new Map();
    db.prepare(`SELECT m.fecha, m.tipo, m.monto, m.categoria, m.concepto, c.nombre AS caja_nombre
                FROM movs m LEFT JOIN cajas c ON c.id = m.caja
                WHERE m.deleted = 0 AND m.fecha >= ? AND m.fecha <= ?`)
      .all(fechas[0], fechas[fechas.length - 1])
      .forEach(m => { const k = clave(m, m.caja_nombre); if (!hay.has(k)) hay.set(k, []); hay.get(k).push(m.categoria || ''); });
    const marcas = movs.map(() => null);
    for (const soloMismaCategoria of [true, false]) {
      movs.forEach((m, i) => {
        if (marcas[i] !== null) return;
        const libres = hay.get(clave(m, m.caja));
        if (!libres || !libres.length) return;
        const j = soloMismaCategoria ? libres.findIndex(c => may(c) === may(m.categoria)) : 0;
        if (j >= 0) marcas[i] = libres.splice(j, 1)[0];
      });
    }
    return marcas;
  }

  // Las filas repetidas, para que se pueda revisar cuáles son (la pantalla enseña las primeras 100)
  const listaRepetidas = (movs, marcas) => movs.map((m, i) => marcas[i] === null ? null : {
    fecha: m.fecha, tipo: m.tipo, monto: m.monto, caja: m.caja, concepto: m.concepto,
    categoria: m.categoria, en_sistema: may(marcas[i]) === may(m.categoria) ? null : marcas[i],
  }).filter(Boolean);

  const importadoAntes = (hash) => db.prepare(
    'SELECT ts, user_nombre, filename FROM import_log WHERE file_hash = ? AND reverted = 0 ORDER BY ts DESC LIMIT 1').get(hash) || null;

  // Lo que el rol no puede crear
  function bloqueoPara(rol, plan) {
    if (rol === 'admin') return null;
    const partes = [];
    if (plan.newCajas.length) partes.push(`cuentas nuevas (${plan.newCajas.map(c => c.nombre).join(', ')})`);
    if (plan.newGroups.length) partes.push(`grupos nuevos (${plan.newGroups.map(g => g.nombre).join(', ')})`);
    return partes.length ? `Este archivo crearía ${partes.join(' y ')}; eso solo lo puede hacer el administrador. Revisa que los nombres estén bien escritos.` : null;
  }

  function limpiarPendientes(userId) {
    const ahora = Date.now();
    for (const [k, p] of pendientes) if (p.userId === userId || ahora - p.at > VIGENCIA_MS) pendientes.delete(k);
    while (pendientes.size >= MAX_PENDIENTES) pendientes.delete(pendientes.keys().next().value);
  }

  // ---------- Vista previa ----------
  app.post('/api/import/preview', auth, puedeImportar, upload.single('file'), (req, res) => {
    if (!req.file) return res.status(400).json({ error: 'No se envió archivo' });
    try {
      const parsed = parseImportFile(req.file.buffer, req.file.originalname);
      const plan = planear(parsed);
      const hash = crypto.createHash('sha256').update(req.file.buffer).digest('hex');

      // Ingresos y gastos sin traspasos, igual que en las pantallas
      const nombresGrupo = plan.newGroups.map(g => ({ id: `nuevo:${g.tipo}|${may(g.nombre)}`, nombre: g.nombre }));
      const idGrupo = new Map(db.prepare('SELECT id, nombre, tipo FROM groups WHERE deleted = 0').all().map(g => [`${g.tipo}|${may(g.nombre)}`, g.id]));
      const catsNuevas = plan.newCats.map(c => ({
        nombre: c.nombre, tipo: c.tipo,
        group_id: c.grupo ? (idGrupo.get(`${c.tipo}|${may(c.grupo)}`) || `nuevo:${c.tipo}|${may(c.grupo)}`) : null,
      }));
      const esTraspaso = detectorDeBD(db, catsNuevas, nombresGrupo);
      const t = totales(plan.movs, esTraspaso);
      const propios = plan.movs.filter(m => !esTraspaso(m));
      const fechas = plan.movs.map(m => m.fecha).sort();

      const lista = listaRepetidas(plan.movs, marcarRepetidos(plan.movs));

      limpiarPendientes(req.user.id);
      const folio = crypto.randomUUID();
      pendientes.set(folio, {
        userId: req.user.id, at: Date.now(), parsed, hash,
        filename: req.file.originalname, formato: /\.csv$/i.test(req.file.originalname) ? 'csv' : 'xlsx',
      });

      res.json({
        ok: true,
        token: folio,
        stats: {
          movimientos: plan.movs.length,
          ingresos_count: propios.filter(m => m.tipo === 'INGRESO').length,
          gastos_count: propios.filter(m => m.tipo === 'GASTO').length,
          total_ingresos: t.ingreso,
          total_gastos: t.gasto,
          neto: t.neto,
          traspaso_entra: t.traspasoEntra,
          traspaso_sale: t.traspasoSale,
          fecha_min: fechas[0] || null,
          fecha_max: fechas[fechas.length - 1] || null,
          cats_nuevas: plan.newCats.length,
          cajas_nuevas: plan.newCajas.length,
          groups_nuevos: plan.newGroups.length
        },
        newCats: plan.newCats, newCajas: plan.newCajas, newGroups: plan.newGroups,
        warnings: plan.avisos.concat(parsed.warnings),
        omitidas: parsed.omitidas,
        repetidos: { archivo: importadoAntes(hash), filas: lista.length, lista: lista.slice(0, 100) },
        bloqueo: bloqueoPara(req.user.rol, plan)
      });
    } catch (e) {
      console.error('Error en preview:', e);
      if (e.statusCode === 400) return res.status(400).json({ error: e.message });
      res.status(500).json({ error: 'Error leyendo el archivo: ' + e.message });
    }
  });

  // ---------- Guardar lo de la vista previa ----------
  function vigente(req) {
    const p = pendientes.get(String(req.body?.token || ''));
    return p && p.userId === req.user.id && Date.now() - p.at <= VIGENCIA_MS ? p : null;
  }

  app.post('/api/import/commit', auth, puedeImportar, (req, res, next) => {
    if (!vigente(req)) {
      return res.status(410).json({ error: 'La vista previa ya no está disponible. Vuelve a subir el archivo.', code: 'PREVIEW_CADUCADA' });
    }
    if (req.user.rol === 'admin') return next();
    return requirePin(req, res, next);
  }, (req, res) => {
    const folio = String(req.body.token);
    const p = vigente(req);
    const plan = planear(p.parsed); // la base pudo cambiar desde la vista previa
    const bloqueo = bloqueoPara(req.user.rol, plan);
    if (bloqueo) return res.status(403).json({ error: bloqueo });

    const duplicados = ['omitir', 'incluir'].includes(req.body.duplicados) ? req.body.duplicados : null;
    const marcas = marcarRepetidos(plan.movs);
    const repetidas = marcas.map(x => x !== null);
    const nRepetidas = repetidas.filter(Boolean).length;
    const archivoAntes = importadoAntes(p.hash);
    if ((nRepetidas || archivoAntes) && !duplicados) {
      return res.status(409).json({
        error: `Este archivo tiene ${nRepetidas} movimiento(s) que ya están en el sistema. Elige si se omiten o se incluyen.`,
        code: 'IMPORT_REPETIDO', filas: nRepetidas, archivo: archivoAntes,
        lista: listaRepetidas(plan.movs, marcas).slice(0, 100)
      });
    }
    const movs = duplicados === 'omitir' ? plan.movs.filter((_, i) => !repetidas[i]) : plan.movs;
    if (!movs.length) return res.status(400).json({ error: 'No queda nada por importar: esos movimientos ya están en el sistema.' });

    const importId = newId('imp-');
    const now = Date.now();
    try {
      const tx = db.transaction(() => {
        const groupsMap = new Map(db.prepare('SELECT id, nombre, tipo FROM groups WHERE deleted = 0').all().map(g => [`${g.tipo}|${may(g.nombre)}`, g.id]));
        const insGrupo = db.prepare('INSERT INTO groups (id, tipo, nombre, orden, updated_at, deleted, import_id) VALUES (?, ?, ?, ?, ?, 0, ?)');
        for (const g of plan.newGroups) {
          const id = newId('g-');
          insGrupo.run(id, g.tipo, g.nombre, g.orden || 0, now, importId);
          groupsMap.set(`${g.tipo}|${may(g.nombre)}`, id);
        }

        const insCaja = db.prepare(`INSERT INTO cajas (id, tipo, nombre, banco, numero, saldo_inicial, fecha_inicial, moneda, permite_negativo, archivada, orden, color, icon, updated_at, deleted, import_id)
          VALUES (?, ?, ?, ?, ?, ?, ?, 'MXN', ?, 0, 0, ?, ?, ?, 0, ?)`);
        const ESTILO = { EFECTIVO: ['#2EC27E', '💵'], BANCO: ['#3B82F6', '🏦'], CREDITO: ['#FF6B35', '💳'] };
        for (const c of plan.newCajas) {
          const [color, icon] = ESTILO[c.tipo] || ESTILO.EFECTIVO;
          insCaja.run(newId('caja-'), c.tipo || 'EFECTIVO', c.nombre, c.banco || null, c.numero || null,
            c.saldo_inicial || 0, c.fecha_inicial, c.permite_negativo ? 1 : 0, color, icon, now, importId);
        }

        const insCat = db.prepare('INSERT INTO cats (id, nombre, tipo, icon, color, group_id, updated_at, deleted, import_id) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?)');
        for (const c of plan.newCats) {
          const groupId = c.grupo ? groupsMap.get(`${c.tipo}|${may(c.grupo)}`) || null : null;
          insCat.run(newId('cat-'), c.nombre, c.tipo, c.icon || '📌', c.color || '#6B7280', groupId, now, importId);
        }

        const cajasMap = new Map(db.prepare('SELECT id, nombre FROM cajas WHERE deleted = 0').all().map(c => [may(c.nombre), c.id]));
        const insMov = db.prepare(`INSERT INTO movs (id, fecha, tipo, categoria, concepto, monto, metodo, caja, usuario, notas, src, user_id, created_at, updated_at, deleted, import_id, afecta_saldo, area, responsable)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'import', ?, ?, ?, 0, ?, ?, ?, ?)`);
        for (const m of movs) {
          insMov.run(newId('m-imp-'), m.fecha, m.tipo, m.categoria, m.concepto, m.monto, m.metodo,
            cajasMap.get(may(m.caja)), m.usuario || req.user.nombre, m.notas, req.user.id, now, now, importId, m.afecta_saldo,
            m.area, m.responsable);
        }

        const n = { movsInsertados: movs.length, catsInsertadas: plan.newCats.length, cajasInsertadas: plan.newCajas.length, groupsInsertados: plan.newGroups.length };
        db.prepare(`INSERT INTO import_log (id, ts, user_id, user_nombre, filename, formato, total_movs, total_cats, total_cajas, total_groups, reverted, file_hash)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?)`).run(importId, now, req.user.id, req.user.nombre, p.filename, p.formato,
          n.movsInsertados, n.catsInsertadas, n.cajasInsertadas, n.groupsInsertados, p.hash);
        audit(req, 'import', 'movs', importId, JSON.stringify({ ...n, filename: p.filename, repetidas: nRepetidas, duplicados }));
        return n;
      });
      const result = tx();
      pendientes.delete(folio);
      res.json({ ok: true, importId, omitidosPorRepetidos: plan.movs.length - movs.length, ...result });
    } catch (e) {
      console.error('Error en commit:', e);
      res.status(500).json({ error: 'Error al importar: ' + e.message });
    }
  });

  // Todo lo que puede apuntar a una cuenta. Algunas tablas solo existen en producción.
  const USOS_DE_CAJA = [
    ['movs', 'caja'], ['movs', 'caja_destino'], ['arqueos', 'caja_id'], ['user_cajas', 'caja_id'],
    ['ordenes_compra', 'caja_id'], ['cxp_abonos', 'caja_id'], ['ventas', 'caja_id'],
    ['ventas_detalle_cortes', 'caja_efectivo_id'], ['ventas_detalle_cortes', 'caja_banco_id'],
    ['viaticos', 'caja_origen'], ['viaticos', 'caja_ajuste'], ['nominas_periodos', 'caja_id'],
    ['nominas_pagos', 'caja_id'], ['prestamos', 'caja_origen'], ['prestamos_abonos', 'caja_id'],
    ['comisiones_mensuales_periodos', 'caja_id'],
  ];
  function consultasDeUsoDeCaja() {
    return USOS_DE_CAJA.map(([tabla, col]) => {
      const cols = db.prepare(`PRAGMA table_info(${tabla})`).all().map(c => c.name);
      if (!cols.includes(col)) return null;
      const vivos = cols.includes('deleted') ? ' AND COALESCE(deleted, 0) = 0' : '';
      return db.prepare(`SELECT 1 FROM ${tabla} WHERE ${col} = ?${vivos} LIMIT 1`);
    }).filter(Boolean);
  }

  // ---------- Revertir: lo importado, sin dejar movimientos huérfanos ----------
  app.post('/api/import/revert/:id', auth, requireAdmin, (req, res) => {
    const importId = req.params.id;
    const log = db.prepare('SELECT * FROM import_log WHERE id = ?').get(importId);
    if (!log) return res.status(404).json({ error: 'Import no encontrado' });
    if (log.reverted) return res.status(400).json({ error: 'Este import ya fue revertido' });

    const now = Date.now();
    const conservados = { cajas: [], cats: [], groups: [] };
    db.transaction(() => {
      db.prepare('UPDATE movs SET deleted = 1, updated_at = ? WHERE import_id = ? AND deleted = 0').run(now, importId);
      // Lo que creó el import y ya usa otra cosa se queda
      const borrarSiLibre = (tabla, lista, enUso) => {
        const borrar = db.prepare(`UPDATE ${tabla} SET deleted = 1, updated_at = ? WHERE id = ?`);
        for (const x of db.prepare(`SELECT * FROM ${tabla} WHERE import_id = ? AND deleted = 0`).all(importId)) {
          if (enUso(x)) lista.push(x.nombre); else borrar.run(now, x.id);
        }
      };
      const cajaUsada = consultasDeUsoDeCaja();
      const catUsada = db.prepare('SELECT 1 FROM movs WHERE deleted = 0 AND tipo = ? AND categoria = ? LIMIT 1');
      const grupoUsado = db.prepare('SELECT 1 FROM cats WHERE deleted = 0 AND group_id = ? LIMIT 1');
      borrarSiLibre('cajas', conservados.cajas, c => cajaUsada.some(q => q.get(c.id)));
      borrarSiLibre('cats', conservados.cats, c => catUsada.get(c.tipo, c.nombre));
      borrarSiLibre('groups', conservados.groups, g => grupoUsado.get(g.id));
      db.prepare('UPDATE import_log SET reverted = 1, reverted_at = ? WHERE id = ?').run(now, importId);
    })();
    audit(req, 'revert_import', 'import', importId, JSON.stringify({ conservados }));
    res.json({ ok: true, conservados });
  });

  app.get('/api/import/log', auth, puedeImportar, (_req, res) => {
    res.json({ entries: db.prepare('SELECT * FROM import_log ORDER BY ts DESC LIMIT 100').all() });
  });
};
