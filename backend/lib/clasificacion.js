// La regla de traspasos (clasifica.js, la misma de la app) con los datos de la base
const Clasif = require('../../clasifica.js');

// Clasificación guardada desde el Reporte Financiero (null si nadie la ha guardado)
function leerClasificacion(db) {
  const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(Clasif.CLAVE);
  try {
    const v = row && JSON.parse(row.value);
    return v && typeof v === 'object' ? v : null;
  } catch (_) { return null; }
}

// catsExtra/groupsExtra: los que un archivo por importar todavía no ha creado
function detectorDeBD(db, catsExtra = [], groupsExtra = []) {
  const cats = db.prepare('SELECT nombre, tipo, group_id FROM cats WHERE deleted = 0').all();
  const groups = db.prepare('SELECT id, nombre FROM groups WHERE deleted = 0').all();
  return Clasif.detector(cats.concat(catsExtra), groups.concat(groupsExtra), leerClasificacion(db));
}

module.exports = { leerClasificacion, detectorDeBD, totales: Clasif.totales };
