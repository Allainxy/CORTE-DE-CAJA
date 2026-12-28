// Lectura de archivos Excel/CSV para el importador. Sin base de datos ni Express.
// La fecha y el monto salen del VALOR de la celda, no del texto que Excel muestra.
const XLSX = require('xlsx');
const { round2 } = require('./money');

const MAX_MOVS = 50000;
const DIA_MS = 86400000;

const texto = (v) => (v == null ? '' : String(v)).trim();
// Encabezados y nombres de hoja sin importar mayúsculas, acentos ni espacios
const clave = (s) => texto(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[\s_]+/g, '_');

function fechaISO(y, m, d) {
  const t = new Date(Date.UTC(y, m - 1, d));
  if (y < 2000 || y > 2100 || t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
  return t.toISOString().slice(0, 10);
}

// Número de serie de Excel, o texto AAAA-MM-DD / día/mes/año (año de 2 o 4 dígitos)
function parseFecha(v, sistema1904) {
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null;
    const d = new Date(Date.UTC(1899, 11, 30) + (Math.floor(v) + (sistema1904 ? 1462 : 0)) * DIA_MS);
    return Number.isNaN(d.getTime()) ? null : fechaISO(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate());
  }
  const s = texto(v);
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T].*)?$/);
  if (m) return fechaISO(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4}|\d{2})(?:\s.*)?$/);
  if (m) return fechaISO(m[3].length === 2 ? 2000 + +m[3] : +m[3], +m[2], +m[1]);
  return null;
}

// Número tal cual; texto en formato mexicano (1,500.75) o europeo (1.500,75).
// "1.500" no se adivina: puede ser mil quinientos o uno y medio.
function parseMonto(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? round2(v) : null;
  let s = texto(v).replace(/\s*(MXN|M\.N\.)$/i, '');
  let signo = 1;
  const paren = s.match(/^\((.*)\)$/);
  if (paren) { signo = -1; s = paren[1].trim(); }
  if (s.startsWith('-')) { signo = -signo; s = s.slice(1).trim(); }
  s = s.replace(/^\$\s*/, '');
  if (s.startsWith('-')) { signo = -signo; s = s.slice(1).trim(); }
  let n = null;
  if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) n = s.replace(/,/g, '');
  else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) || /^\d{1,3}(\.\d{3}){2,}$/.test(s)) n = s.replace(/\./g, '').replace(',', '.');
  else if (/^\d+,\d{1,2}$/.test(s)) n = s.replace(',', '.');
  else if (/^\d+(\.\d+)?$/.test(s) && !/^[1-9]\d{0,2}\.\d{3}$/.test(s)) n = s;
  return n === null ? null : round2(signo * Number(n));
}

function leerLibro(buffer, filename) {
  if (/\.csv$/i.test(filename)) {
    let txt = buffer.toString('utf8');
    if (txt.includes('\uFFFD')) txt = buffer.toString('latin1'); // CSV guardado en ANSI por Excel
    // raw: que la librería no convierta las fechas al orden estadounidense
    return XLSX.read(txt.replace(/^\uFEFF/, ''), { type: 'string', raw: true });
  }
  return XLSX.read(buffer, { type: 'buffer' });
}

// Filas de una hoja: n = número de fila en Excel, v = valores reales, t = texto mostrado
function filas(ws) {
  const opc = (raw) => ({ defval: '', raw });
  const reales = XLSX.utils.sheet_to_json(ws, opc(true));
  const vistos = XLSX.utils.sheet_to_json(ws, opc(false));
  const norm = (o) => { const r = {}; for (const k of Object.keys(o)) r[clave(k)] = o[k]; return r; };
  return reales.map((f, i) => ({ n: f.__rowNum__ + 1, v: norm(f), t: norm(vistos[i] || f) }));
}

const COLUMNAS = ['fecha', 'tipo', 'categoria', 'monto'];

function leerMov({ n, v, t }, sistema1904, avisar) {
  const omitir = (motivo) => { avisar(`Fila ${n}: ${motivo} → no se importa`); return null; };
  const fecha = parseFecha(v.fecha, sistema1904);
  if (!fecha) return omitir(`fecha no reconocida (${texto(t.fecha) || 'vacía'})`);
  const tipo = texto(t.tipo).toUpperCase();
  if (tipo !== 'INGRESO' && tipo !== 'GASTO') return omitir(`tipo inválido (${texto(t.tipo) || 'vacío'})`);
  const categoria = texto(t.categoria);
  if (!categoria) return omitir('categoría vacía');
  if (categoria.toUpperCase() === '__TRANSFERENCIA__') return omitir('es un traspaso entre cuentas; regístralo con el botón Transferir');
  const monto = parseMonto(v.monto);
  if (monto === null || monto <= 0) return omitir(`monto no válido (${texto(t.monto) || 'vacío'})`);
  return {
    fecha, tipo, categoria, monto,
    concepto: texto(t.concepto) || categoria,
    metodo: texto(t.metodo).toUpperCase() || 'EFECTIVO',
    caja: texto(t.caja) || 'Caja Principal',
    usuario: texto(t.usuario),
    notas: texto(t.notas),
    area: texto(t.area).slice(0, 80),
    responsable: texto(t.responsable).slice(0, 80),
    grupo: texto(t.grupo) || null,
    afecta_saldo: ['0', 'NO'].includes(texto(v.afecta_saldo).toUpperCase()) ? 0 : 1,
  };
}

// → { movs, cats, cajas, groups, warnings, omitidas }
function parseImportFile(buffer, filename) {
  const libro = leerLibro(buffer, filename);
  const sistema1904 = !!libro.Workbook?.WBProps?.date1904;
  const res = { movs: [], cats: [], cajas: [], groups: [], warnings: [], omitidas: 0 };
  const avisar = (w) => res.warnings.push(w);
  const hoja = (...nombres) => {
    const sn = libro.SheetNames.find(x => nombres.includes(clave(x)));
    return sn ? libro.Sheets[sn] : null;
  };

  const principal = hoja('movimientos', 'movs', 'movimiento')
    || (libro.SheetNames.length === 1 ? libro.Sheets[libro.SheetNames[0]] : null);
  if (!principal) avisar('No se encontró la hoja MOVIMIENTOS y hay varias hojas. Nombra la principal como "MOVIMIENTOS".');
  else {
    const rows = filas(principal);
    const faltan = rows.length ? COLUMNAS.filter(c => !(c in rows[0].v)) : [];
    if (faltan.length) {
      avisar(`A la hoja de movimientos le faltan las columnas: ${faltan.join(', ')}.`);
      res.omitidas = rows.length;
    } else {
      for (const f of rows) {
        const m = leerMov(f, sistema1904, avisar);
        if (m) res.movs.push(m); else res.omitidas++;
      }
    }
  }

  const nombreYTipo = (f, tipos, que) => {
    const nombre = texto(f.t.nombre);
    const tipo = texto(f.t.tipo).toUpperCase();
    if (nombre && tipos.includes(tipo)) return { nombre, tipo };
    avisar(`Hoja de ${que}, fila ${f.n}: falta el nombre o el tipo no es válido → no se importa`);
    return null;
  };

  const sCats = hoja('categorias', 'cats');
  if (sCats) for (const f of filas(sCats)) {
    const base = nombreYTipo(f, ['INGRESO', 'GASTO'], 'categorías');
    if (!base) continue;
    res.cats.push({ ...base, grupo: texto(f.t.grupo) || null, icon: texto(f.t.icono || f.t.icon) || '📌', color: texto(f.t.color) || '#6B7280' });
  }

  const sCajas = hoja('cajas', 'caja', 'cuentas');
  if (sCajas) for (const f of filas(sCajas)) {
    const base = nombreYTipo(f, ['EFECTIVO', 'BANCO', 'CREDITO'], 'cajas');
    if (!base) continue;
    const saldo = texto(f.v.saldo_inicial) ? parseMonto(f.v.saldo_inicial) : 0;
    if (saldo === null) avisar(`Hoja de cajas, fila ${f.n}: saldo inicial no reconocido (${texto(f.t.saldo_inicial)}); queda en 0`);
    const fecha = texto(f.v.fecha_inicial) ? parseFecha(f.v.fecha_inicial, sistema1904) : null;
    if (texto(f.v.fecha_inicial) && !fecha) avisar(`Hoja de cajas, fila ${f.n}: fecha inicial no reconocida (${texto(f.t.fecha_inicial)})`);
    res.cajas.push({
      ...base,
      banco: texto(f.t.banco) || null,
      numero: texto(f.t.numero) || null,
      saldo_inicial: saldo || 0,
      fecha_inicial: fecha,
      permite_negativo: base.tipo === 'CREDITO' || clave(f.t.permite_negativo) === 'si' ? 1 : 0,
    });
  }

  const sGroups = hoja('grupos', 'grupo', 'groups');
  if (sGroups) for (const f of filas(sGroups)) {
    const base = nombreYTipo(f, ['INGRESO', 'GASTO'], 'grupos');
    if (base) res.groups.push({ ...base, orden: parseInt(f.v.orden, 10) || 0 });
  }

  if (res.movs.length > MAX_MOVS) {
    const err = new Error(`El archivo contiene ${res.movs.length} movimientos válidos; el máximo permitido por importación es ${MAX_MOVS}. Divide el archivo en partes más pequeñas.`);
    err.statusCode = 400;
    throw err;
  }
  return res;
}

module.exports = { parseFecha, parseMonto, parseImportFile, clave, MAX_MOVS };
