// clasifica.js — Qué es ingreso o gasto y qué solo mueve dinero entre cuentas.
// Una sola regla para todas las pantallas: la del Reporte Financiero (clasificación por
// categoría guardada en el servidor, ajuste 'finrep_classification') más los traspasos
// hechos con el botón (transfer_id). Los SALDOS de las cajas no dependen de esto.
(function (root) {
  const CLAVE = 'finrep_classification';
  const TRANSFERENCIA = '__TRANSFERENCIA__'; // categoría que pone el botón Transferir

  // Sección de una categoría que nadie ha arrastrado en el Reporte Financiero
  function porDefecto(catNombre, cat, grupo) {
    const n = (catNombre || '').toUpperCase();
    const gn = ((grupo && grupo.nombre) || '').toUpperCase();
    // Un traspaso lo es entre o salga (el nombre manda sobre el tipo)
    if (n === TRANSFERENCIA || /TRASPAS/.test(n)) return 'transfer';
    if (/MERCANC|BOBINA|BOLSA|ETIQUET|EMPAQUE|INSUMO/.test(n) || /MERCANC|EMPAQUE|INSUMO|COSTO/.test(gn)) return 'costo';
    if (cat && cat.tipo === 'INGRESO') return 'ingreso';
    if (/TRANSFER|PAGO CREDIT|PRESTAMO|DEPOSITO|KONFIO/.test(n) || /TRASPAS|TRANSFER|CREDIT|PRESTAMO/.test(gn)) return 'transfer';
    return 'gasto';
  }

  // Devuelve seccion(nombreDeCategoria) con la clasificación guardada y la regla por defecto
  function seccionador(cats, groups, guardada) {
    // Si un nombre existe como ingreso y como gasto, se toma el de gasto (en cualquier orden)
    const catMap = {};
    (cats || []).forEach(c => { if (!catMap[c.nombre] || c.tipo === 'GASTO') catMap[c.nombre] = c; });
    const groupMap = {}; (groups || []).forEach(g => { groupMap[g.id] = g; });
    const vistas = new Map();
    return (nombre) => {
      if (!vistas.has(nombre)) {
        const cat = catMap[nombre];
        vistas.set(nombre, nombre === TRANSFERENCIA ? 'transfer'
          : (guardada && guardada[nombre]) || porDefecto(nombre, cat, cat && groupMap[cat.group_id]));
      }
      return vistas.get(nombre);
    };
  }

  // Sección de un movimiento en el Reporte Financiero ('seccion' viene de seccionador). Sin
  // categoría no hay nada que clasificar y manda su tipo: un ingreso sin TIPO no es un gasto.
  function seccionDeMov(m, seccion) {
    if (m.afecta_saldo === 0 || m.afecta_saldo === false) return 'noafecta';
    if (m.transfer_id) return 'transfer';
    const sec = seccion(m.categoria || 'SIN CATEGORÍA');
    const sinCategoria = !m.categoria || m.categoria === 'SIN CATEGORÍA';
    if (!sinCategoria || sec === 'transfer') return sec;
    return m.tipo === 'INGRESO' ? 'ingreso' : 'gasto';
  }

  // Devuelve esTraspaso(mov): botón Transferir, o categoría en la sección de traspasos
  function detector(cats, groups, guardada) {
    const seccion = seccionador(cats, groups, guardada);
    return (m) => !!m.transfer_id || seccion(m.categoria || 'SIN CATEGORÍA') === 'transfer';
  }

  // Suma en centavos para no arrastrar errores de punto flotante
  function totales(movs, esTraspaso) {
    let ingreso = 0, gasto = 0, entra = 0, sale = 0;
    for (const m of movs) {
      const c = Math.round((Number(m.monto) || 0) * 100);
      const traspaso = esTraspaso ? esTraspaso(m) : false;
      if (m.tipo === 'INGRESO') { if (traspaso) entra += c; else ingreso += c; }
      else if (m.tipo === 'GASTO') { if (traspaso) sale += c; else gasto += c; }
    }
    return { ingreso: ingreso / 100, gasto: gasto / 100, neto: (ingreso - gasto) / 100, traspasoEntra: entra / 100, traspasoSale: sale / 100 };
  }

  const api = { CLAVE, TRANSFERENCIA, porDefecto, seccionador, seccionDeMov, detector, totales };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KBotClasif = api;
})(typeof window !== 'undefined' ? window : this);
