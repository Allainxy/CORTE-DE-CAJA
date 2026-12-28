// Guardia de permisos por rol (la regla es permisos.js, la misma de la app). La llama auth()
// de server.js, ya con el rol leído de la BD, y decide por el método y el patrón registrado
// de la ruta. Lo que no está en la lista se rechaza: una ruta de escritura nueva nace
// cerrada para usuario y consulta. admin y gerente pasan y deciden los candados de cada ruta.
const { puede, puedeEditarMov } = require('../../permisos.js');
const { TRANSFERENCIA } = require('../../clasifica.js');

const LECTURAS = new Set(['GET', 'HEAD', 'OPTIONS']);
const YA_GUARDADO = 'ya-guardado'; // reintento: la guardia contesta ok y no pasa a la ruta

module.exports = function crearGuardia(db, userCanUseCaja) {
  // POST /api/movs de un usuario: un alta, o el reenvío/edición de un movimiento suyo
  function movPermitido(user, m) {
    if (!m.id) return true; // la ruta responde 400
    if (typeof m.id !== 'string' || (m.caja && typeof m.caja !== 'string')) return false;
    const previo = db.prepare(`SELECT user_id, caja, src, deleted, transfer_id, cxp_id, orden_id, abono_id, updated_at
      FROM movs WHERE id = ?`).get(m.id);
    // Reintento de la cola de algo ya guardado (que un jefe quizá ya borró o movió): no es más
    // nuevo, así que el upsert de la ruta no escribe nada y responde applied:false
    if (previo && Number(m.updated_at) > 0 && Number(m.updated_at) <= previo.updated_at) return true;
    if (m.transfer_id || m.caja_destino) return false;
    // La categoría reservada del botón Transferir sacaría el monto de ingresos y gastos
    if (String(m.categoria || '').toUpperCase() === TRANSFERENCIA) return false;
    const usaCaja = (caja) => userCanUseCaja(user.id, caja, user.rol);
    if (!usaCaja(m.caja || 'caja-principal')) return false; // mismo default que la ruta
    // Un usuario solo captura y corrige lo hecho a mano. Otro valor haría pasar el movimiento por
    // uno de otro módulo (un GASTO 'venta-detalle' deja de mover caja).
    if ((m.src || 'manual') !== 'manual') return false;
    if (!previo) return true;
    // puedeEditarMov también exige que lo guardado sea manual. !deleted: el upsert lo reviviría
    return !previo.deleted && puedeEditarMov(user, previo) && usaCaja(previo.caja);
  }

  // POST /api/cats de un usuario: solo altas. Un id que ya existe con el mismo tipo y nombre es un
  // reintento de la cola: se contesta ok sin escribir (la ruta es un upsert: desharía lo que
  // cambió un jefe y reviviría las borradas).
  function catPermitida(_user, c) {
    if (!c.id || !c.nombre) return true; // la ruta responde 400
    if (typeof c.id !== 'string') return false;
    const previa = db.prepare('SELECT tipo, nombre FROM cats WHERE id = ?').get(c.id);
    if (previa) return previa.tipo === c.tipo && previa.nombre === c.nombre && YA_GUARDADO;
    // clasifica.js busca la categoría por nombre: repetir uno cambiaría cómo cuentan los
    // movimientos ya capturados. Solo un INGRESO con nombre de GASTO no influye (manda el gasto).
    const limpio = (s) => String(s).trim().toUpperCase();
    return !db.prepare('SELECT tipo, nombre FROM cats WHERE deleted = 0').all()
      .some(x => limpio(x.nombre) === limpio(c.nombre) && !(c.tipo === 'INGRESO' && x.tipo === 'GASTO'));
  }

  // Lo único que un usuario puede escribir, además de su contraseña
  const CAPTURA = {
    'POST /api/movs': { accion: 'movimientos', revisa: movPermitido },
    'POST /api/arqueos': { accion: 'arqueos' },
    'POST /api/cats': { accion: 'categoria-nueva', revisa: catPermitida },
  };

  function permitido(req) {
    const rol = req.user?.rol;
    if (LECTURAS.has(req.method) || rol === 'admin' || rol === 'gerente') return true;
    const ruta = `${req.method} ${req.route?.path}`;
    if (ruta === 'POST /api/me/password') return rol === 'usuario' || rol === 'consulta';
    const captura = CAPTURA[ruta];
    if (!captura || !puede(rol, captura.accion)) return false;
    return !captura.revisa || captura.revisa(req.user, req.body || {});
  }

  return function guardia(req, res, next) {
    const pasa = permitido(req);
    if (pasa === YA_GUARDADO) return res.json({ ok: true });
    if (pasa) return next();
    res.status(403).json({ error: 'No tienes permiso para hacer esto', code: 'SIN_PERMISO' });
  };
};
