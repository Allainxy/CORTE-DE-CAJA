// Qué movimientos cuentan como ingreso o gasto y cuáles solo mueven dinero entre cuentas.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const C = require(path.join(__dirname, '..', '..', 'clasifica.js'));

const groups = [{ id: 'g-fin', nombre: 'GASTOS FINANCIEROS' }, { id: 'g-pre', nombre: 'PRESTAMOS' }, { id: 'g-otros', nombre: 'OTROS INGRESOS' }];
const cats = [
  { nombre: 'VENTAS RUTAS', tipo: 'INGRESO' },
  { nombre: 'DEPOSITO EFECTIVO', tipo: 'INGRESO', group_id: 'g-otros' },
  { nombre: 'PRESTAMO', tipo: 'INGRESO', group_id: 'g-pre' },
  { nombre: 'TRASPASO ENTRE CUENTAS', tipo: 'GASTO', group_id: 'g-fin' },
  { nombre: 'PRESTAMOS EMPLEADOS', tipo: 'GASTO' },
  { nombre: 'MERCANCIA', tipo: 'GASTO' },
];
// Lo que hay guardado en el Reporte Financiero
const guardada = { 'DEPOSITO EFECTIVO': 'transfer', 'TRASPASO ENTRE CUENTAS': 'transfer', 'PRESTAMOS EMPLEADOS': 'gasto' };
const mov = (categoria, tipo, extra = {}) => ({ categoria, tipo, monto: 100, ...extra });

test('manda la clasificación guardada; lo no configurado sigue la regla del Reporte Financiero', () => {
  const es = C.detector(cats, groups, guardada);
  assert.strictEqual(es(mov('DEPOSITO EFECTIVO', 'INGRESO')), true);
  assert.strictEqual(es(mov('TRASPASO ENTRE CUENTAS', 'GASTO')), true);
  assert.strictEqual(es(mov('TRASPASO ENTRE CUENTAS', 'INGRESO')), true, 'la categoría vale para los dos lados');
  assert.strictEqual(es(mov('PRESTAMOS EMPLEADOS', 'GASTO')), false, 'configurado como gasto aunque el nombre diga préstamo');
  assert.strictEqual(es(mov('PRESTAMO', 'INGRESO')), false, 'ingreso sin configurar sigue contando');
  assert.strictEqual(es(mov('VENTAS RUTAS', 'INGRESO')), false);
  assert.strictEqual(es(mov('MERCANCIA', 'GASTO')), false);
});

test('sin clasificación guardada usa la regla por defecto', () => {
  const es = C.detector(cats, groups, null);
  assert.strictEqual(es(mov('TRASPASO ENTRE CUENTAS', 'GASTO')), true);
  assert.strictEqual(es(mov('DEPOSITO EFECTIVO', 'INGRESO')), false);
  assert.strictEqual(es(mov('MERCANCIA', 'GASTO')), false);
});

test('los traspasos hechos con el botón nunca cuentan', () => {
  const es = C.detector(cats, groups, guardada);
  assert.strictEqual(es(mov('__TRANSFERENCIA__', 'GASTO', { transfer_id: 't-1' })), true);
  assert.strictEqual(es(mov('VENTAS RUTAS', 'INGRESO', { transfer_id: 't-2' })), true);
});

test('una pata de traspaso editada (sin transfer_id) sigue sin contar; nombre de ambos tipos sin importar el orden', () => {
  // Al arrancar, el servidor crea __TRANSFERENCIA__ como categoría de ingreso y de gasto
  const dobles = [{ nombre: '__TRANSFERENCIA__', tipo: 'INGRESO' }, { nombre: '__TRANSFERENCIA__', tipo: 'GASTO' },
    { nombre: 'PAGO TARJETA KONFIO', tipo: 'GASTO' }, { nombre: 'PAGO TARJETA KONFIO', tipo: 'INGRESO' }];
  for (const orden of [dobles, dobles.slice().reverse()]) {
    const es = C.detector(orden, [], { __TRANSFERENCIA__: 'ingreso' });
    assert.strictEqual(es(mov('__TRANSFERENCIA__', 'INGRESO')), true);
    assert.strictEqual(es(mov('PAGO TARJETA KONFIO', 'INGRESO')), true);
  }
  assert.strictEqual(C.detector(cats, groups, null)(mov('TRASPASO ENTRE CUENTAS', 'INGRESO')), true);
});

test('totales: ingresos y gastos sin traspasos, con lo apartado a la vista', () => {
  const es = C.detector(cats, groups, guardada);
  const t = C.totales([
    mov('VENTAS RUTAS', 'INGRESO', { monto: 1000 }),
    mov('MERCANCIA', 'GASTO', { monto: 300.1 }),
    mov('MERCANCIA', 'GASTO', { monto: 0.2 }),
    mov('DEPOSITO EFECTIVO', 'INGRESO', { monto: 500 }),
    mov('TRASPASO ENTRE CUENTAS', 'GASTO', { monto: 200 }),
  ], es);
  assert.deepStrictEqual(t, { ingreso: 1000, gasto: 300.3, neto: 699.7, traspasoEntra: 500, traspasoSale: 200 });
});

test('Reporte Financiero: sin categoría manda el tipo; un ingreso sin TIPO no sale como gasto', () => {
  const sec = C.seccionador(cats, groups, guardada);
  for (const categoria of ['', null, undefined, 'SIN CATEGORÍA']) {
    assert.strictEqual(C.seccionDeMov(mov(categoria, 'INGRESO'), sec), 'ingreso', String(categoria));
    assert.strictEqual(C.seccionDeMov(mov(categoria, 'GASTO'), sec), 'gasto', String(categoria));
  }
  // Lo que no depende de la categoría sigue igual
  assert.strictEqual(C.seccionDeMov(mov('', 'INGRESO', { afecta_saldo: 0 }), sec), 'noafecta');
  assert.strictEqual(C.seccionDeMov(mov('', 'INGRESO', { transfer_id: 't-1' }), sec), 'transfer');
  // Si alguien puso SIN CATEGORÍA en traspasos, es traspaso igual que en las demás pantallas
  const conTraspaso = C.seccionador(cats, groups, { 'SIN CATEGORÍA': 'transfer' });
  assert.strictEqual(C.seccionDeMov(mov('', 'INGRESO'), conTraspaso), 'transfer');
  // Con categoría, ella decide si es costo o traspaso
  assert.strictEqual(C.seccionDeMov(mov('MERCANCIA', 'GASTO'), sec), 'costo');
  assert.strictEqual(C.seccionDeMov(mov('VENTAS RUTAS', 'INGRESO'), sec), 'ingreso');
  assert.strictEqual(C.seccionDeMov(mov('DEPOSITO EFECTIVO', 'INGRESO'), sec), 'transfer');
});

// El mismo nombre como gasto y como ingreso, cada uno en su grupo
const gruposDobles = [{ id: 'g-may', nombre: 'GASTOS DE MAYOREO' }, { id: 'g-oi', nombre: 'OTROS INGRESOS' }];
const dobleViaticos = [{ nombre: 'VIATICOS MAYOREO', tipo: 'GASTO', group_id: 'g-may' }, { nombre: 'VIATICOS MAYOREO', tipo: 'INGRESO', group_id: 'g-oi' }];

test('Reporte Financiero: un ingreso con nombre también de gasto suma en INGRESOS y en su grupo', () => {
  for (const orden of [dobleViaticos, dobleViaticos.slice().reverse()]) {
    const sec = C.seccionador(orden, gruposDobles, null);
    assert.strictEqual(C.seccionDeMov(mov('VIATICOS MAYOREO', 'INGRESO'), sec), 'ingreso');
    assert.strictEqual(C.seccionDeMov(mov('VIATICOS MAYOREO', 'GASTO'), sec), 'gasto');
    const catDe = C.buscadorDeCat(orden);
    assert.strictEqual(catDe('VIATICOS MAYOREO', 'INGRESO').group_id, 'g-oi');
    assert.strictEqual(catDe('VIATICOS MAYOREO', 'GASTO').group_id, 'g-may');
    assert.strictEqual(catDe('VIATICOS MAYOREO').group_id, 'g-may', 'sin tipo, la de gasto: la misma que decide la sección');
  }
});

test('Reporte Financiero: ni el nombre ni lo guardado convierten un ingreso en gasto, ni al revés', () => {
  const sec = C.seccionador([{ nombre: 'VENTA DE BOLSA', tipo: 'INGRESO' }, { nombre: 'BOLSA', tipo: 'GASTO' }], [],
    { REEMBOLSO: 'gasto', RECUPERACION: 'costo', COMISIONES: 'ingreso', FLETE: 'costo' });
  for (const n of ['VENTA DE BOLSA', 'REEMBOLSO', 'RECUPERACION']) assert.strictEqual(C.seccionDeMov(mov(n, 'INGRESO'), sec), 'ingreso', n);
  assert.strictEqual(C.seccionDeMov(mov('COMISIONES', 'GASTO'), sec), 'gasto');
  assert.strictEqual(C.seccionDeMov(mov('BOLSA', 'GASTO'), sec), 'costo');
  assert.strictEqual(C.seccionDeMov(mov('FLETE', 'GASTO'), sec), 'costo');
});

test('panel de configurar: lo que solo es ingreso no cae en costo ni gastos; un gasto no cae en ingresos', () => {
  assert.strictEqual(C.segunTipo('costo', false), 'ingreso');
  assert.strictEqual(C.segunTipo('gasto', false), 'ingreso');
  assert.strictEqual(C.segunTipo('ingreso', true), 'gasto');
  assert.strictEqual(C.segunTipo('costo', true), 'costo');
  assert.strictEqual(C.segunTipo('transfer', true), 'transfer');
  assert.strictEqual(C.segunTipo('transfer', false), 'transfer');
});

test('cada movimiento pesa igual en el FLUJO del reporte que en totales (sin los que no mueven saldo)', () => {
  const todas = dobleViaticos.concat(cats, [{ nombre: 'VENTA DE BOLSA', tipo: 'INGRESO' }, { nombre: 'PRESTAMO', tipo: 'GASTO' }]);
  const nombres = ['VIATICOS MAYOREO', 'VENTA DE BOLSA', 'MERCANCIA', 'PRESTAMO', 'DEPOSITO EFECTIVO', 'SIN DAR DE ALTA', '', 'SIN CATEGORÍA', C.TRANSFERENCIA];
  const signo = { ingreso: 1, costo: -1, gasto: -1 };
  for (const clase of [null, 'ingreso', 'costo', 'gasto', 'transfer']) {
    const conf = clase && Object.fromEntries(nombres.map(n => [n || 'SIN CATEGORÍA', clase]));
    const sec = C.seccionador(todas, gruposDobles, conf), es = C.detector(todas, gruposDobles, conf);
    for (const categoria of nombres) for (const tipo of ['INGRESO', 'GASTO']) for (const extra of [{}, { afecta_saldo: 0 }, { transfer_id: 't-1' }]) {
      const m = mov(categoria, tipo, extra);
      const esperado = C.totales(extra.afecta_saldo === 0 ? [] : [m], es).neto;
      assert.strictEqual((signo[C.seccionDeMov(m, sec)] || 0) * m.monto, esperado, JSON.stringify({ clase, ...m }));
    }
  }
});
