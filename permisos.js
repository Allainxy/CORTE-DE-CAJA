// permisos.js — Qué puede hacer cada rol. Una sola regla para la app y el servidor.
//   admin / gerente    todo lo que ya podían (cada pantalla y ruta conserva sus candados)
//   usuario            capturar movimientos (crear y editar los suyos hechos a mano), arqueos y
//                      categoría nueva
//   consulta u otro    solo lectura
// Cambiar la propia contraseña no pasa por aquí: el servidor lo permite a los cuatro roles.
(function (root) {
  const DE_USUARIO = ['movimientos', 'arqueos', 'categoria-nueva'];
  const esJefe = (rol) => rol === 'admin' || rol === 'gerente';

  function puede(rol, accion) {
    return esJefe(rol) || (rol === 'usuario' && DE_USUARIO.includes(accion));
  }

  // Un usuario solo edita lo que él capturó a mano (src 'manual' o vacío: ni XML, ni importado, ni
  // de otro módulo) y que no venga de Transferir, CxP o Compras
  function puedeEditarMov(user, mov) {
    if (!user) return false;
    if (esJefe(user.rol)) return true;
    return user.rol === 'usuario' && !!user.id && !!mov && mov.user_id === user.id
      && (!mov.src || mov.src === 'manual')
      && !mov.transfer_id && !mov.cxp_id && !mov.orden_id && !mov.abono_id;
  }

  const api = { puede, puedeEditarMov };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KBotPermisos = api;
})(typeof window !== 'undefined' ? window : this);
