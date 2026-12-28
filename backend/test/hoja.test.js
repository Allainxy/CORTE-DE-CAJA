// Lógica de la Hoja de caja (captura tipo Excel): fechas, montos, pegado, validación y permisos.
// Todos los datos son inventados.
const { test } = require('node:test');
const assert = require('node:assert');
const path = require('node:path');
const H = require(path.join(__dirname, '..', '..', 'hoja.js'));

const cats = [
  { id: 'c1', nombre: 'VENTAS RUTAS', tipo: 'INGRESO' },
  { id: 'c2', nombre: 'GASOLINA', tipo: 'GASTO' },
  { id: 'c3', nombre: 'NÓMINAS', tipo: 'GASTO' },
  { id: 'c4', nombre: 'PRESTAMO', tipo: 'INGRESO' },
  { id: 'c5', nombre: 'VARIOS', tipo: 'GASTO' },
  { id: 'c6', nombre: 'VARIOS', tipo: 'INGRESO' },
  { id: 'c7', nombre: '__TRANSFERENCIA__', tipo: 'GASTO' },
  { id: 'c8', nombre: 'CATEGORIA BORRADA', tipo: 'GASTO', deleted: 1 },
];
const HOY = '2026-12-27';
const ana = { id: 'u1', nombre: 'Ana Prueba', rol: 'usuario' };
const jefe = { id: 'u9', nombre: 'Jefe Prueba', rol: 'admin' };
const renglon = (extra = {}) => H.renglonNuevo({ fecha: '26/12/2026', concepto: 'Carga camioneta', tipo: 'GASOLINA', egreso: '500', ...extra });
const mov = (extra = {}) => ({
  id: 'm1798000000000111', fecha: '2026-12-26', tipo: 'GASTO', categoria: 'GASOLINA', concepto: 'Carga camioneta',
  monto: 500, metodo: 'EFECTIVO', caja: 'caja-1', usuario: 'Ana Prueba', notas: '', src: 'manual', user_id: 'u1', ...extra,
});

// ---------- Mes y semana ----------
test('mes y semana: lunes a domingo, del mes donde cae el jueves', () => {
  const de = (f) => { const s = H.mesSemana(f); return `${s.mes} ${s.semana} ${s.anio}`; };
  assert.strictEqual(de('2026-12-27'), 'DICIEMBRE 4 2026'); // domingo: cierra la semana del 21
  assert.strictEqual(de('2026-12-21'), 'DICIEMBRE 4 2026');
  assert.strictEqual(de('2026-12-28'), 'DICIEMBRE 5 2026');
  assert.strictEqual(de('2026-08-03'), 'AGOSTO 1 2026'); // regla confirmada por el dueño
  assert.strictEqual(de('2026-08-02'), 'JULIO 5 2026');
  assert.strictEqual(de('2026-09-30'), 'OCTUBRE 1 2026'); // miércoles cuyo jueves ya es octubre
  assert.deepStrictEqual(H.mesSemana('2026-09-30'), { anio: 2026, mesNum: 10, mes: 'OCTUBRE', semana: 1, clave: '2026-10' });
});

test('mes y semana: cambio de año y año bisiesto', () => {
  assert.strictEqual(H.mesSemana('2025-12-29').clave, '2026-01');
  assert.strictEqual(H.mesSemana('2025-12-29').semana, 1);
  assert.strictEqual(H.mesSemana('2027-01-01').clave, '2026-12');
  assert.strictEqual(H.mesSemana('2027-01-01').semana, 5);
  assert.strictEqual(H.mesSemana('2027-01-04').clave, '2027-01');
  assert.strictEqual(H.mesSemana('2024-02-29').clave, '2024-02');
  assert.strictEqual(H.mesSemana('2024-02-29').semana, 5);
  assert.strictEqual(H.mesSemana('2028-02-29').clave, '2028-03');
});

test('mes y semana: sin fecha válida no hay nada', () => {
  for (const f of ['', null, undefined, '2026-02-30', '27/12/2026', 'hola']) assert.strictEqual(H.mesSemana(f), null, String(f));
});

test('rango del mes de la hoja: semanas completas, de lunes a domingo', () => {
  assert.deepStrictEqual(H.rangoMes('2026-12'), { desde: '2026-11-30', hasta: '2027-01-03', texto: '30/11 al 03/01' });
  assert.strictEqual(H.rangoMes('2026-08').texto, '03/08 al 30/08');
  assert.strictEqual(H.rangoMes('2027-01').texto, '04/01 al 31/01');
  // Cinco años mes por mes contra mesSemana: los extremos son de ese mes y el día de junto ya no
  const mas = (iso, n) => new Date(Date.parse(iso + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  for (let i = 0; i < 60; i++) {
    const clave = new Date(Date.UTC(2025, i, 1)).toISOString().slice(0, 7);
    const { desde, hasta } = H.rangoMes(clave);
    const suyos = [mas(desde, -1), desde, hasta, mas(hasta, 1)].map(f => H.mesSemana(f).clave === clave);
    assert.deepStrictEqual(suyos, [false, true, true, false], clave);
  }
  for (const k of ['', null, undefined, '2026', '2026-13', '2026-00', '2026-12-01']) assert.strictEqual(H.rangoMes(k), null, String(k));
});

// ---------- Fechas ----------
test('leerFecha: cortas, siempre día/mes', () => {
  const casos = {
    '27/12': '2026-12-27', '27/12/2026': '2026-12-27', '27/12/25': '2025-12-27', '27-12-2026': '2026-12-27',
    '3/8/2026': '2026-08-03', '03.08.2026': '2026-08-03', '2026-12-27': '2026-12-27', ' 27/12/2026 ': '2026-12-27',
    '27-dic': '2026-12-27', '27-DIC.': '2026-12-27', '1-Ene-26': '2026-01-01', '29-Dec-25': '2025-12-29',
    '5 ago 2026': '2026-08-05', '15/sept/2026': '2026-09-15', '29/12/2025 0:00': '2025-12-29',
  };
  for (const [t, iso] of Object.entries(casos)) assert.strictEqual(H.leerFecha(t, HOY), iso, t);
});

test('leerFecha: las fechas largas que copia Excel', () => {
  const casos = {
    'Monday, December 29, 2025': '2025-12-29',
    'lunes, 29 de diciembre de 2025': '2025-12-29',
    'LUNES 29 DE DICIEMBRE DEL 2025': '2025-12-29',
    'Miércoles, 5 de agosto de 2026': '2026-08-05',
    'sábado, 26 de diciembre de 2026': '2026-12-26',
    'December 29, 2025': '2025-12-29',
    '29 de diciembre': '2026-12-29',
    'mié 5-ago': '2026-08-05',
    'Mar 3, 2026': '2026-03-03',
    'mar, 3 mar 2026': '2026-03-03',
    'mar 3/03/2026': '2026-03-03',
    'Tue, Mar 3, 2026': '2026-03-03',
    'lunes,\u00a029 de diciembre de 2025': '2025-12-29',
  };
  for (const [t, iso] of Object.entries(casos)) assert.strictEqual(H.leerFecha(t, HOY), iso, t);
});

test('leerFecha: fechas imposibles o que no son fechas', () => {
  const malas = ['31/02/2026', '29/02/2026', '31/04', '00/01', '1/13/2026', '12/31/2026', '32 de enero de 2026',
    'febrero 30, 2026', '27', '27.12', '45000', 'hola', 'AGOSTO', 'SEMANA 5', '', '   ', null, undefined, '27/12/1899', '1,500.00'];
  for (const t of malas) assert.strictEqual(H.leerFecha(t, HOY), null, String(t));
  assert.strictEqual(H.leerFecha('29/02/2028', HOY), '2028-02-29');
  assert.strictEqual(H.leerFecha('29/02/2000', HOY), '2000-02-29');
});

test('leerFecha sin año: toma el que corresponde al cambiar de año', () => {
  assert.strictEqual(H.leerFecha('29/12', '2027-01-03'), '2026-12-29', 'en enero, diciembre es del año pasado');
  assert.strictEqual(H.leerFecha('02/01', '2026-12-28'), '2027-01-02', 'a fin de año, enero cercano es el siguiente');
  assert.strictEqual(H.leerFecha('15/03', '2026-12-27'), '2026-03-15', 'marzo ya pasó: no se manda al futuro');
  assert.strictEqual(H.leerFecha('20/12', '2026-12-01'), '2026-12-20');
  assert.strictEqual(H.leerFecha('31/12', '2025-12'), '2025-12-31', 'la referencia puede ser el mes que se ve');
  assert.strictEqual(H.leerFecha('1-mar', '2025-03'), '2025-03-01');
  assert.strictEqual(H.leerFecha('29/02', '2028-03-01'), '2028-02-29');
  assert.strictEqual(H.leerFecha('29/02', '2029-01-05'), '2028-02-29');
  assert.strictEqual(H.leerFecha('29/02', '2027-01-10'), null);
});

test('leerFecha sin año viendo un mes anterior: la fecha de hoy no se va un año atrás', () => {
  const de = (f, mes) => H.leerFecha(f, mes, HOY);
  assert.strictEqual(de('27/12', '2026-10'), '2026-12-27');
  assert.strictEqual(de('15/06', '2026-03'), '2026-06-15');
  assert.strictEqual(de('15/03', '2026-10'), '2026-03-15');
  assert.strictEqual(de('29/12', '2026-01'), '2025-12-29', 'entre dos años gana el más cercano al mes visto');
  // La pantalla solo pasa el mes: hoy sale del reloj
  const ahora = new Date();
  const dd = String(ahora.getDate()).padStart(2, '0'), mm = String(ahora.getMonth() + 1).padStart(2, '0');
  const tresAntes = new Date(Date.UTC(ahora.getFullYear(), ahora.getMonth() - 3, 1)).toISOString().slice(0, 7);
  assert.strictEqual(H.leerFecha(`${dd}/${mm}`, tresAntes), `${ahora.getFullYear()}-${mm}-${dd}`);
});

test('formatoFecha', () => {
  assert.strictEqual(H.formatoFecha('2026-08-03'), '03/08/2026');
  assert.strictEqual(H.formatoFecha(''), '');
  assert.strictEqual(H.formatoFecha(undefined), '');
  assert.strictEqual(H.formatoFecha('algo raro'), 'algo raro');
});

// ---------- Montos ----------
test('leerMonto: con $ y comas, y también 1.500,75', () => {
  const casos = {
    '$1,500.75': 1500.75, ' $ 1,500.75 ': 1500.75, '1500': 1500, '1,500': 1500, '1.500,75': 1500.75, '1500,75': 1500.75,
    '$12,345,678.90': 12345678.9, '500 MXN': 500, 'MXN 500': 500, '.50': 0.5, '1500.756': 1500.76,
    '$\u00a01,500.00\u00a0': 1500, '1.234.567': 1234567,
  };
  for (const [t, n] of Object.entries(casos)) assert.strictEqual(H.leerMonto(t), n, t);
  assert.strictEqual(H.leerMonto(1500.756), 1500.76);
});

test('leerMonto: vacío, cero de contabilidad, negativos e ilegibles', () => {
  for (const t of ['', '   ', null, undefined]) assert.strictEqual(H.leerMonto(t), null, String(t));
  for (const t of ['0', '$0.00', '-', '$ -', '$-', ' $  -   ']) assert.strictEqual(H.leerMonto(t), 0, t);
  for (const t of ['(500.00)', '-$500', '$-500', '-500', '$ (500)']) assert.strictEqual(H.leerMonto(t), -500, t);
  // "1.500" no se adivina: puede ser mil quinientos o uno y medio (igual que el importador)
  for (const t of ['1.500', 'abc', '12abc', '1,50,000', '#¡REF!', '=A1+B1', '1..5', '$', NaN, Infinity]) {
    assert.ok(Number.isNaN(H.leerMonto(t)), String(t));
  }
});

test('formatoMonto', () => {
  assert.strictEqual(H.formatoMonto(1500.75), '1,500.75');
  assert.strictEqual(H.formatoMonto(1234567), '1,234,567.00');
  assert.strictEqual(H.formatoMonto(-2.5), '-2.50');
  assert.strictEqual(H.formatoMonto(0), '0.00');
  for (const v of [undefined, null, '', NaN]) assert.strictEqual(H.formatoMonto(v), '');
});

// ---------- Pegado desde Excel ----------
const FILA = { fecha: '03/08/2026', concepto: 'Venta ruta', tipo: 'VENTAS RUTAS', area: 'Rutas', responsable: 'Ana', ingreso: '1,500.00', egreso: '' };
const SIN_MES = '03/08/2026\tVenta ruta\tVENTAS RUTAS\tRutas\tAna\t$1,500.00\t\r\n';
const CON_MES = 'AGOSTO\tSEMANA 1\t' + SIN_MES;

test('pegado: con o sin MES y SEMANA, en la columna que sea', () => {
  for (const texto of [SIN_MES, CON_MES]) {
    for (const columna of ['mes', 'semana', 'fecha', 'concepto', 'area']) {
      const r = H.leerPegado(texto, { columna, ref: HOY });
      // un bloque SIN_MES (7 columnas) sí cabe a partir de MES o SEMANA: se alinea por la fecha
      assert.deepStrictEqual(r.renglones, [FILA], `${columna} ${texto === CON_MES ? 'con' : 'sin'} MES`);
      assert.deepStrictEqual(r.columnas, H.CAMPOS);
    }
  }
});

test('pegado en CONCEPTO de un bloque que empieza en FECHA: va desde FECHA', () => {
  const r = H.leerPegado('20/12/2026\tHielo\tGASOLINA\n21/12/2026\tGas\tGASOLINA\n', { columna: 'concepto', ref: HOY });
  assert.deepStrictEqual(r.columnas, ['fecha', 'concepto', 'tipo']);
  assert.deepStrictEqual(r.renglones.map(x => [x.fecha, x.concepto, x.tipo]),
    [['20/12/2026', 'Hielo', 'GASOLINA'], ['21/12/2026', 'Gas', 'GASOLINA']]);
  // una sola columna de fechas se queda donde se pegó
  assert.deepStrictEqual(H.leerPegado('20/12\n21/12\n', { columna: 'concepto', ref: HOY }).columnas, ['concepto']);
});

test('pegado: un bloque que empieza en SEMANA', () => {
  const r = H.leerPegado('SEMANA 1\t' + SIN_MES, { columna: 'fecha', ref: HOY });
  assert.deepStrictEqual(r.renglones, [FILA]);
});

test('pegado: fechas largas y sin año quedan como dd/mm/aaaa; lo imposible se queda como venía', () => {
  const t = 'Monday, December 29, 2025\tA\nlunes, 29 de diciembre de 2025\tB\n27/12\tC\n31/02/2026\tD\n';
  const r = H.leerPegado(t, { columna: 'fecha', ref: HOY });
  assert.deepStrictEqual(r.renglones.map(x => [x.fecha, x.concepto]),
    [['29/12/2025', 'A'], ['29/12/2025', 'B'], ['27/12/2026', 'C'], ['31/02/2026', 'D']]);
  assert.deepStrictEqual(r.columnas, ['fecha', 'concepto']);
  // Aunque ninguna fecha sea posible, no se desalinea
  const mala = H.leerPegado('31/02/2026\tD\n', { columna: 'mes', ref: HOY });
  assert.strictEqual(mala.renglones[0].fecha, '31/02/2026');
  assert.strictEqual(mala.renglones[0].concepto, 'D');
});

test('pegado: celdas de varias líneas entre comillas', () => {
  const r = H.leerPegado('03/08/2026\t"Pago de\r\nrenta ""local"""\tVARIOS\t\t\t\t$500.00\r\n04/08/2026\tOtro\t\t\t\t\t20\r\n', { ref: HOY });
  assert.strictEqual(r.renglones.length, 2);
  assert.strictEqual(r.renglones[0].concepto, 'Pago de renta "local"');
  assert.strictEqual(r.renglones[0].egreso, '500.00');
  assert.strictEqual(r.renglones[1].concepto, 'Otro');
});

test('pegado: las comillas que son parte del texto no se tocan ni se comen renglones', () => {
  const r = H.leerPegado('Tubo 1/2" PVC\n"Especial"\n"sin cerrar\tGASOLINA\n4" x "3"\n', { columna: 'concepto' });
  assert.deepStrictEqual(r.renglones.map(x => x.concepto), ['Tubo 1/2" PVC', '"Especial"', '"sin cerrar', '4" x "3"']);
  assert.strictEqual(r.renglones[2].tipo, 'GASOLINA');
});

test('pegado parcial: solo llena desde la columna donde se pega', () => {
  const a = H.leerPegado('Gasolina\tGASOLINA\nHielo\t\n', { columna: 'concepto' });
  assert.deepStrictEqual(a.columnas, ['concepto', 'tipo']);
  assert.deepStrictEqual(a.renglones.map(x => [x.concepto, x.tipo, x.fecha]), [['Gasolina', 'GASOLINA', ''], ['Hielo', '', '']]);
  const b = H.leerPegado('100\r\n1.500,75\r\nabc\r\n', { columna: 'egreso' });
  assert.deepStrictEqual(b.columnas, ['egreso']);
  assert.deepStrictEqual(b.renglones.map(x => x.egreso), ['100.00', '1,500.75', 'abc']);
  assert.deepStrictEqual(H.leerPegado('100\t\n', { columna: 'ingresos' }).columnas, ['ingreso', 'egreso']);
});

test('pegado: ignora renglones vacíos, los que solo traen MES/SEMANA, ceros "$ -" y columnas de más', () => {
  const t = 'AGOSTO\tSEMANA 1\t03/08/2026\tUno\t\t\t\t$ -\t$ 50.00\t$ 9,999.00\n'
    + '\t\t\t\t\t\t\t\t\t\n'
    + 'AGOSTO\tSEMANA 1\t\t\t\t\t\t$ -\t$ -\t$ 9,999.00\n';
  const r = H.leerPegado(t, { columna: 'mes', ref: HOY });
  assert.strictEqual(r.renglones.length, 1);
  assert.strictEqual(r.renglones[0].ingreso, '');
  assert.strictEqual(r.renglones[0].egreso, '50.00');
  assert.deepStrictEqual(Object.keys(r.renglones[0]).sort(), H.CAMPOS.slice().sort());
});

test('pegado: la fila de encabezados se salta y manda el orden de las columnas', () => {
  const t = 'MES\tSEMANA\tFECHA\tCONCEPTO\tTIPO\tÁREA\tRESPONSABLE\tINGRESOS\tEGRESOS\tSALDO\n' + CON_MES;
  const r = H.leerPegado(t, { columna: 'concepto', ref: HOY });
  assert.strictEqual(r.encabezado, true);
  assert.deepStrictEqual(r.renglones, [FILA]);
  const otro = H.leerPegado('Fecha\tEgresos\tConcepto\n27/12\t40\tHielo\n', { columna: 'fecha', ref: HOY });
  assert.deepStrictEqual(otro.renglones.map(x => [x.fecha, x.egreso, x.concepto]), [['27/12/2026', '40.00', 'Hielo']]);
  const una = H.leerPegado('CONCEPTO\nHielo\n', { columna: 'concepto' });
  assert.deepStrictEqual(una.renglones.map(x => x.concepto), ['Hielo']);
});

test('pegado: celdas vacías no desalinean el bloque', () => {
  const t = 'AGOSTO\tSEMANA 1\t03/08/2026\tUno\t\t\t\t10\t\n\t\t\tSin fecha\t\t\t\t\t20\n';
  const r = H.leerPegado(t, { columna: 'fecha', ref: HOY });
  assert.deepStrictEqual(r.renglones.map(x => [x.fecha, x.concepto, x.ingreso, x.egreso]),
    [['03/08/2026', 'Uno', '10.00', ''], ['', 'Sin fecha', '', '20.00']]);
  // Renglón completo sin fechas pegado desde A1
  const s = H.leerPegado('\tHielo\t\t\t\t\t15\n', { columna: 'mes' });
  assert.strictEqual(s.renglones[0].concepto, 'Hielo');
  assert.strictEqual(s.renglones[0].egreso, '15.00');
  const m = H.leerPegado('AGOSTO\tSEMANA 1\t\tHielo\n', { columna: 'fecha' });
  assert.strictEqual(m.renglones[0].concepto, 'Hielo');
});

test('pegado: nada que leer', () => {
  for (const t of ['', '\r\n', '\t\t\n', null, undefined]) {
    assert.deepStrictEqual(H.leerPegado(t, { columna: 'fecha' }), { columnas: [], renglones: [], encabezado: false });
  }
});

test('esBloque distingue un pegado de hoja de un texto suelto', () => {
  assert.strictEqual(H.esBloque('a\tb'), true);
  assert.strictEqual(H.esBloque('a\nb\n'), true);
  assert.strictEqual(H.esBloque('500\r\n'), false, 'una sola celda copiada trae salto al final');
  assert.strictEqual(H.esBloque('hola'), false);
  assert.strictEqual(H.esBloque(''), false);
});

// ---------- Validación ----------
const validar = (extra, opc = {}) => H.validarRenglon(renglon(extra), { cats, ref: HOY, ...opc });

test('renglón válido: dirección según la columna y categoría con su nombre real', () => {
  const v = validar({ tipo: ' gasolina ', concepto: '  Carga   camioneta ', area: ' Rutas ', responsable: 'Luis' });
  assert.strictEqual(v.ok, true);
  assert.deepStrictEqual(v.errores, {});
  assert.strictEqual(v.faltaTipo, false);
  assert.deepStrictEqual(v.datos, { fecha: '2026-12-26', tipo: 'GASTO', categoria: 'GASOLINA', concepto: 'Carga camioneta', monto: 500, area: 'Rutas', responsable: 'Luis' });
  assert.strictEqual(validar({ tipo: 'nominas' }).datos.categoria, 'NÓMINAS');
  assert.strictEqual(validar({ tipo: 'varios' }).datos.categoria, 'VARIOS');
  assert.strictEqual(validar({ tipo: 'varios', egreso: '', ingreso: '10' }).datos.tipo, 'INGRESO');
  assert.strictEqual(validar({ ingreso: '0', egreso: '500' }).datos.tipo, 'GASTO', 'un cero no cuenta como cantidad');
  assert.strictEqual(validar({ ingreso: '$ -' }).ok, true);
});

test('TIPO vacío se permite y se marca', () => {
  const v = validar({ tipo: '' });
  assert.strictEqual(v.ok, true);
  assert.strictEqual(v.faltaTipo, true);
  assert.strictEqual(v.avisos.tipo, 'Falta tipo');
  assert.strictEqual(v.datos.categoria, '');
});

test('TIPO que no existe, del otro lado, traspaso o borrado: error', () => {
  for (const tipo of ['COMIDA', '__TRANSFERENCIA__', 'CATEGORIA BORRADA']) assert.ok(validar({ tipo }).errores.tipo, tipo);
  assert.match(validar({ tipo: 'VENTAS RUTAS' }).errores.tipo, /INGRESOS/);
  assert.match(validar({ tipo: 'GASOLINA', egreso: '', ingreso: '5' }).errores.tipo, /EGRESOS/);
  // sin cantidad todavía no se sabe el lado: solo se revisa que exista
  assert.strictEqual(validar({ tipo: 'VENTAS RUTAS', egreso: '' }).errores.tipo, undefined);
});

test('cantidades: exactamente una y mayor a cero', () => {
  assert.ok(validar({ ingreso: '10', egreso: '20' }).errores.egreso);
  assert.strictEqual(validar({ egreso: '' }).errores.ingreso, 'Falta la cantidad');
  assert.strictEqual(validar({ egreso: '0' }).errores.ingreso, 'Falta la cantidad');
  assert.match(validar({ egreso: '-5' }).errores.egreso, /negativa/);
  assert.ok(validar({ egreso: 'abc' }).errores.egreso);
  assert.ok(validar({ egreso: '1.500' }).errores.egreso);
  assert.strictEqual(validar({ egreso: '1.500,75' }).datos.monto, 1500.75);
  assert.strictEqual(validar({ egreso: '0.001' }).errores.ingreso, 'Falta la cantidad');
});

test('fecha y concepto obligatorios; con error no hay datos', () => {
  const v = validar({ fecha: '', concepto: '   ' });
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.errores.fecha, 'Falta la fecha');
  assert.strictEqual(v.errores.concepto, 'Falta el concepto');
  assert.strictEqual(v.datos, null);
  assert.strictEqual(validar({ fecha: '31/02/2026' }).errores.fecha, 'Fecha no válida');
  const vacio = H.validarRenglon({}, { cats });
  assert.strictEqual(vacio.ok, false);
  assert.ok(vacio.errores.fecha && vacio.errores.concepto && vacio.errores.ingreso);
});

test('renglonNuevo y estaVacio', () => {
  assert.deepStrictEqual(H.renglonNuevo(), { fecha: '', concepto: '', tipo: '', area: '', responsable: '', ingreso: '', egreso: '' });
  assert.strictEqual(H.estaVacio(H.renglonNuevo()), true);
  assert.strictEqual(H.estaVacio(H.renglonNuevo({ concepto: '  ' })), true);
  assert.strictEqual(H.estaVacio(H.renglonNuevo({ area: 'x' })), false);
  assert.strictEqual(H.estaVacio(null), true);
});

// ---------- Renglón <-> movimiento ----------
test('alta: el movimiento tiene la forma de la captura normal', () => {
  const ahora = 1798300000000;
  const m = H.renglonAMov(renglon({ area: 'Rutas', responsable: 'Luis' }), { cats, ref: HOY, ahora, user: ana, caja: { id: 'caja-b', tipo: 'BANCO' } });
  assert.match(m.id, new RegExp('^m' + ahora));
  assert.deepStrictEqual({ ...m, id: 'x' }, {
    id: 'x', fecha: '2026-12-26', tipo: 'GASTO', categoria: 'GASOLINA', concepto: 'Carga camioneta', monto: 500,
    metodo: 'TRANSFERENCIA', caja: 'caja-b', usuario: 'Ana Prueba', notas: '', src: 'manual', user_id: 'u1',
    created_at: ahora, area: 'Rutas', responsable: 'Luis',
  });
});

test('alta: método según la caja, sin usuario (modo local), sin caja o inválido', () => {
  assert.strictEqual(H.metodoDeCaja({ tipo: 'EFECTIVO' }), 'EFECTIVO');
  assert.strictEqual(H.metodoDeCaja({ tipo: 'BANCO' }), 'TRANSFERENCIA');
  assert.strictEqual(H.metodoDeCaja({ tipo: 'CREDITO' }), 'TARJETA');
  assert.strictEqual(H.metodoDeCaja({ tipo: 'TARJETA' }), 'TARJETA');
  assert.strictEqual(H.metodoDeCaja(undefined), 'EFECTIVO');
  const caja = { id: 'caja-1', tipo: 'EFECTIVO' };
  const local = H.renglonAMov(renglon(), { cats, ref: HOY, caja, user: null });
  assert.strictEqual(local.usuario, '');
  assert.strictEqual('user_id' in local, false);
  assert.strictEqual(H.renglonAMov(renglon(), { cats, ref: HOY, user: ana }), null);
  assert.strictEqual(H.renglonAMov(renglon({ concepto: '' }), { cats, ref: HOY, user: ana, caja }), null);
});

test('ids únicos aunque se creen en el mismo milisegundo', () => {
  const ids = new Set(Array.from({ length: 2000 }, () => H.nuevoId(1798300000000)));
  assert.strictEqual(ids.size, 2000);
});

test('editar conserva todo lo que la hoja no toca', () => {
  const original = mov({
    id: 'm-imp-abc', src: 'import', metodo: 'CHEQUE', notas: 'nota previa', usuario: 'Otra Persona', user_id: 'u5',
    import_id: 'imp-1', afecta_saldo: 1, created_at: 123, caja_destino: null, transfer_id: null, deleted: 0, area: 'Bodega', responsable: 'Luis',
  });
  const r = H.movARenglon(original);
  r.concepto = 'Corregido';
  const nuevo = H.renglonAMov(r, { original, cats, ref: HOY, user: jefe, caja: { id: 'otra', tipo: 'BANCO' } });
  assert.deepStrictEqual(nuevo, { ...original, concepto: 'Corregido' });
  assert.notStrictEqual(nuevo, original);
  assert.strictEqual(original.concepto, 'Carga camioneta', 'no se modifica el original');
});

test('editar: cambiar de columna cambia la dirección', () => {
  const original = mov({ categoria: 'VARIOS' });
  const r = { ...H.movARenglon(original), ingreso: '500', egreso: '' };
  const nuevo = H.renglonAMov(r, { original, cats, ref: HOY });
  assert.strictEqual(nuevo.tipo, 'INGRESO');
  assert.strictEqual(nuevo.id, original.id);
});

test('movimiento -> renglón -> movimiento no cambia nada', () => {
  const casos = [
    mov({ area: 'Rutas', responsable: 'Ana' }),
    mov({ monto: 1234.5678, area: '', responsable: '' }),
    mov({ categoria: '', area: '', responsable: '' }),
    // categoría borrada o del otro lado: si no se toca, no estorba
    mov({ categoria: 'YA NO EXISTE', area: '', responsable: '' }),
    mov({ categoria: 'VENTAS RUTAS', area: '', responsable: '' }),
  ];
  for (const m of casos) {
    assert.deepStrictEqual(H.renglonAMov(H.movARenglon(m), { original: m, cats }), m, m.categoria);
  }
  // pero si cambia de columna, la categoría vuelve a revisarse
  const v = casos[3];
  assert.strictEqual(H.renglonAMov({ ...H.movARenglon(v), ingreso: '1', egreso: '' }, { original: v, cats }), null);
});

test('movARenglon: lo que se ve en las celdas', () => {
  assert.deepStrictEqual(H.movARenglon(mov({ monto: 1500.5 })), {
    fecha: '26/12/2026', concepto: 'Carga camioneta', tipo: 'GASOLINA', area: '', responsable: '', ingreso: '', egreso: '1,500.50',
  });
  assert.strictEqual(H.movARenglon(mov({ tipo: 'INGRESO' })).ingreso, '500.00');
  assert.strictEqual(H.movARenglon(mov({ categoria: '__TRANSFERENCIA__' })).tipo, 'TRASPASO');
});

test('huboCambios: pasar por un renglón sin tocarlo no lo guarda', () => {
  const original = mov();
  const r = H.movARenglon(original);
  assert.strictEqual(H.huboCambios(r, original), false);
  assert.strictEqual(H.huboCambios({ ...r, concepto: ' Carga camioneta ' }, original), false);
  assert.strictEqual(H.huboCambios({ concepto: 'Carga camioneta' }, original), false);
  assert.strictEqual(H.huboCambios({ ...r, area: 'Rutas' }, original), true);
  assert.strictEqual(H.huboCambios(H.renglonNuevo(), null), false);
  assert.strictEqual(H.huboCambios(renglon(), null), true);
});

// ---------- Solo lectura ----------
test('los renglones de otros módulos son de solo lectura, con marca y motivo', () => {
  const casos = [
    [{ transfer_id: 't1' }, 'TRASPASO'], [{ src: 'transfer' }, 'TRASPASO'], [{ categoria: '__TRANSFERENCIA__' }, 'TRASPASO'],
    [{ src: 'venta' }, 'VENTAS'], [{ src: 'venta-rapida' }, 'VENTAS'], [{ src: 'venta-detalle', afecta_saldo: 0 }, 'VENTAS'],
    [{ src: 'nomina' }, 'NÓMINA'], [{ id: 'm-cm-123', src: 'manual' }, 'NÓMINA'],
    [{ src: 'prestamo' }, 'PRÉSTAMOS'], [{ src: 'abono-prestamo' }, 'PRÉSTAMOS'],
    [{ src: 'viatico' }, 'VIÁTICOS'], [{ src: 'viatico-comprobacion' }, 'VIÁTICOS'],
    [{ src: 'compra' }, 'COMPRAS'], [{ src: 'compra-item' }, 'COMPRAS'], [{ src: 'compra-dev' }, 'COMPRAS'], [{ orden_id: 'o1' }, 'COMPRAS'],
    [{ src: 'cxp' }, 'CXP'], [{ cxp_id: 'x1' }, 'CXP'], [{ abono_id: 'a1' }, 'CXP'],
    [{ afecta_saldo: 0 }, 'NO AFECTA SALDO'], [{ afecta_saldo: false }, 'NO AFECTA SALDO'],
    [{ src: 'algo-nuevo' }, 'OTRO MÓDULO'],
  ];
  for (const [extra, marca] of casos) {
    for (const user of [jefe, ana]) {
      const r = H.revisarEdicion(mov(extra), user);
      assert.strictEqual(r.editable, false, JSON.stringify(extra));
      assert.strictEqual(r.marca, marca, JSON.stringify(extra));
      assert.ok(r.motivo.length > 5);
    }
  }
});

test('permisos por rol, los mismos de permisos.js', () => {
  const libre = { editable: true, marca: '', motivo: '' };
  for (const src of ['manual', 'import', 'xml', 'recover', undefined, '']) assert.deepStrictEqual(H.revisarEdicion(mov({ src }), jefe), libre, String(src));
  assert.deepStrictEqual(H.revisarEdicion(mov(), ana), libre);
  assert.deepStrictEqual(H.revisarEdicion(mov({ user_id: 'u2' }), { id: 'u3', rol: 'gerente' }), libre);
  assert.strictEqual(H.revisarEdicion(mov({ user_id: 'u2' }), ana).editable, false);
  assert.match(H.revisarEdicion(mov({ user_id: 'u2' }), ana).motivo, /otra persona/);
  assert.strictEqual(H.revisarEdicion(mov(), { id: 'u1', rol: 'consulta' }).editable, false);
  // renglón en blanco (alta)
  assert.deepStrictEqual(H.revisarEdicion(null, ana), libre);
  assert.strictEqual(H.revisarEdicion(null, { id: 'c', rol: 'consulta' }).editable, false);
  assert.strictEqual(H.revisarEdicion(null, null).editable, false);
  assert.deepStrictEqual(H.revisarEdicion(null, null, { sinServidor: true }), libre);
  assert.deepStrictEqual(H.revisarEdicion(mov(), null, { sinServidor: true }), libre);
  assert.strictEqual(H.revisarEdicion(mov({ src: 'nomina' }), null, { sinServidor: true }).editable, false);
});

// ---------- Posibles repetidos ----------
test('repetido: misma caja, fecha, lado, monto y concepto', () => {
  const guardado = mov();
  const igual = mov({ id: 'nuevo', concepto: '  CARGA  Camioneta', categoria: 'VARIOS' });
  assert.deepStrictEqual(H.marcarRepetidos([igual], [guardado]), [{ origen: 'sistema', mov: guardado }]);
  for (const cambio of [{ caja: 'caja-2' }, { fecha: '2026-12-25' }, { tipo: 'INGRESO' }, { monto: 500.01 }, { concepto: 'Otra' }]) {
    assert.deepStrictEqual(H.marcarRepetidos([{ ...igual, ...cambio }], [guardado]), [null], JSON.stringify(cambio));
  }
  assert.deepStrictEqual(H.marcarRepetidos([igual], [{ ...guardado, deleted: 1 }]), [null]);
  assert.deepStrictEqual(H.marcarRepetidos([guardado], [guardado]), [null], 'no es repetido de sí mismo');
});

test('repetido: también dentro de lo pegado, y los inválidos no estorban', () => {
  const a = mov({ id: 'p1' }), b = mov({ id: 'p2' }), c = mov({ id: 'p3' });
  assert.deepStrictEqual(H.marcarRepetidos([a, null, b], []), [null, null, { origen: 'lote', indice: 0 }]);
  const g = mov({ id: 'g1' });
  const r = H.marcarRepetidos([a, b, c], [g]);
  assert.strictEqual(r[0].origen, 'sistema');
  assert.deepStrictEqual(r[1], { origen: 'lote', indice: 0 }, 'el guardado solo se empareja una vez');
  assert.deepStrictEqual(H.marcarRepetidos([], [g]), []);
});

// ---------- Área sugerida ----------
test('área sugerida: la última usada con ese TIPO', () => {
  const movs = [
    mov({ id: 'a', fecha: '2026-11-01', area: 'Bodega' }),
    mov({ id: 'b', fecha: '2026-12-20', area: 'Rutas' }),
    mov({ id: 'c', fecha: '2026-12-22', area: '' }),
    mov({ id: 'd', fecha: '2026-12-25', area: 'Oficina', categoria: 'VARIOS' }),
    mov({ id: 'e', fecha: '2026-12-26', area: 'Borrada', deleted: 1 }),
  ];
  assert.strictEqual(H.areaSugerida('gasolina', movs), 'Rutas');
  assert.strictEqual(H.areaSugerida('VARIOS', movs), 'Oficina');
  assert.strictEqual(H.areaSugerida('NÓMINAS', movs), '');
  assert.strictEqual(H.areaSugerida('', movs), '');
  const mismoDia = [mov({ id: 'm1798000000000', area: 'Antes' }), mov({ id: 'm1798000009999', area: 'Después' })];
  assert.strictEqual(H.areaSugerida('GASOLINA', mismoDia), 'Después');
  assert.strictEqual(H.areaSugerida('GASOLINA', mismoDia.slice().reverse()), 'Después');
});

// ---------- Aporte del día ----------
test('aporte del día: lo que la persona capturó hoy y cuánto le falta completar', () => {
  const alas = (h, dia = 27) => new Date(2026, 11, dia, h, 0).getTime(); // hora local
  const id = (ms, n) => 'm' + ms + n;
  const movs = [
    mov({ id: id(alas(9), 1) }),
    mov({ id: id(alas(10), 2), categoria: '' }),
    mov({ id: 'm-x', created_at: alas(23), categoria: 'SIN CATEGORÍA', fecha: '2026-11-02' }), // fecha vieja, capturado hoy
    mov({ id: id(alas(9, 26), 3), categoria: '', updated_at: alas(12) }), // capturado ayer y corregido hoy: no cuenta
    mov({ id: id(alas(9), 4), user_id: 'u2' }),
    mov({ id: id(alas(9), 5), deleted: 1 }),
    mov({ id: 'm-imp-1', created_at: alas(9), src: 'import', categoria: '' }),
    mov({ id: 'm-nom-1', updated_at: alas(9), src: 'nomina' }),
  ];
  assert.deepStrictEqual(H.aporteDelDia(movs, ana, '2026-12-27'), {
    capturados: 3, faltanTipo: 2, ids: [id(alas(9), 1), id(alas(10), 2), 'm-x'], idsSinTipo: [id(alas(10), 2), 'm-x'],
  });
  assert.deepStrictEqual(H.aporteDelDia([], ana, '2026-12-27'), { capturados: 0, faltanTipo: 0, ids: [], idsSinTipo: [] });
});

test('aporte del día: un alta de la hoja cuenta hoy', () => {
  const m = H.renglonAMov(renglon(), { cats, ref: HOY, user: ana, caja: { id: 'caja-1', tipo: 'EFECTIVO' } });
  assert.strictEqual(H.aporteDelDia([m], ana).capturados, 1);
  delete m.created_at; // como regresa del servidor: el momento va en el id
  assert.strictEqual(H.aporteDelDia([m], ana).capturados, 1);
});

// ---------- Saldo y envío ----------
test('saldo: un gasto que deja en negativo una caja que no lo permite se confirma, como en la captura', () => {
  const caja = { id: 'caja-1', permite_negativo: 0 };
  const g = (monto) => ({ tipo: 'GASTO', monto }), i = (monto) => ({ tipo: 'INGRESO', monto });
  assert.deepStrictEqual(H.faltaSaldo(caja, 200, [g(500)]), { disponible: 200, gasto: 500 });
  assert.strictEqual(H.faltaSaldo(caja, 200, [g(200)]), null);
  assert.strictEqual(H.faltaSaldo(caja, 0.3, [g(0.1), g(0.2)]), null, 'en centavos: sin error de redondeo');
  assert.strictEqual(H.faltaSaldo({ ...caja, permite_negativo: 1 }, 200, [g(500)]), null);
  assert.strictEqual(H.faltaSaldo(null, 200, [g(500)]), null);
  // Lote: cada renglón cabe, juntos no; un ingreso del mismo lote cuenta
  assert.deepStrictEqual(H.faltaSaldo(caja, 100, [g(80), g(80)]), { disponible: 100, gasto: 160 });
  assert.strictEqual(H.faltaSaldo(caja, 100, [g(80), g(80), i(60)]), null);
  assert.strictEqual(H.faltaSaldo(caja, -50, [i(10)]), null, 'sin gastos no hay nada que preguntar');
  // Corrección: lo que ya estaba descontado vuelve a contar
  assert.deepStrictEqual(H.faltaSaldo(caja, 50, [g(300)], [g(100)]), { disponible: 150, gasto: 300 });
  assert.strictEqual(H.faltaSaldo(caja, -50, [g(100)], [g(100)]), null, 'solo cambió el texto');
  assert.strictEqual(H.faltaSaldo(caja, -50, [g(80)], [g(100)]), null, 'el saldo mejora');
});

test('envío: cuántos movimientos siguen en la cola', () => {
  const cola = [{ method: 'POST', path: '/api/movs', body: { id: 'm1' } }, { method: 'DELETE', path: '/api/movs/m2' }];
  assert.strictEqual(H.sinEnviar(cola, [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }]), 1);
  assert.strictEqual(H.sinEnviar([], [{ id: 'm1' }]), 0);
});
