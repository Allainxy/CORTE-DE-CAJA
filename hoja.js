// hoja.js — Lógica de la Hoja de caja (captura tipo Excel). Sin DOM: fechas, montos, lo que se
// pega desde Excel, validación, renglón <-> movimiento, solo lectura, repetidos y aporte del día.
// Un "renglón" es lo que se ve en las celdas, todo texto:
//   { fecha, concepto, tipo, area, responsable, ingreso, egreso }   (tipo = categoría)
(function (root) {
  const COLUMNAS = ['mes', 'semana', 'fecha', 'concepto', 'tipo', 'area', 'responsable', 'ingreso', 'egreso'];
  const CAMPOS = COLUMNAS.slice(2); // las que se capturan: MES y SEMANA salen de la fecha
  const MESES = ['ENERO', 'FEBRERO', 'MARZO', 'ABRIL', 'MAYO', 'JUNIO', 'JULIO', 'AGOSTO', 'SEPTIEMBRE', 'OCTUBRE', 'NOVIEMBRE', 'DICIEMBRE'];
  const TRASPASO = '__TRANSFERENCIA__';
  const DIA_MS = 86400000;

  const enNode = typeof module !== 'undefined' && module.exports;
  // La regla de roles es la de permisos.js; se pide al usarla para no depender del orden de carga
  const permisos = () => (enNode ? require('./permisos.js') : root.KBotPermisos);

  const limpio = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim();
  // Para comparar sin mayúsculas, acentos ni espacios de más
  const norm = (v) => limpio(v).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const dos = (n) => String(n).padStart(2, '0');

  // ---------- Fechas ----------
  function fechaISO(y, m, d) {
    const t = new Date(Date.UTC(y, m - 1, d));
    if (y < 2000 || y > 2100 || t.getUTCFullYear() !== y || t.getUTCMonth() !== m - 1 || t.getUTCDate() !== d) return null;
    return `${y}-${dos(m)}-${dos(d)}`;
  }

  function utcDe(iso) {
    const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return x && fechaISO(+x[1], +x[2], +x[3]) ? Date.UTC(+x[1], +x[2] - 1, +x[3]) : null;
  }

  // 'AAAA-MM-DD' en la hora local (toISOString daría la fecha de Londres)
  function diaLocal(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    return `${d.getFullYear()}-${dos(d.getMonth() + 1)}-${dos(d.getDate())}`;
  }

  // Semana de lunes a domingo, del mes donde cae su jueves (confirmado por el dueño). El mes de
  // la hoja va por semanas completas: no es el mes calendario.
  function mesSemana(iso) {
    const t = utcDe(iso);
    if (t === null) return null;
    const desdeLunes = (new Date(t).getUTCDay() + 6) % 7;
    const jueves = new Date(t + (3 - desdeLunes) * DIA_MS);
    const anio = jueves.getUTCFullYear(), mesNum = jueves.getUTCMonth() + 1;
    return { anio, mesNum, mes: MESES[mesNum - 1], semana: Math.ceil(jueves.getUTCDate() / 7), clave: `${anio}-${dos(mesNum)}` };
  }

  // Fechas que abarca un mes de la hoja ('AAAA-MM'): del lunes de la semana de su primer jueves al
  // domingo de la del último → { desde, hasta, texto: '30/11 al 03/01' } · null si no es un mes
  function rangoMes(clave) {
    const primero = utcDe(`${clave}-01`);
    if (primero === null) return null;
    const d = new Date(primero);
    const ultimo = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0);
    const dia = (t) => new Date(t).getUTCDay();
    const iso = (t) => new Date(t).toISOString().slice(0, 10);
    const desde = iso(primero + ((4 - dia(primero) + 7) % 7 - 3) * DIA_MS);
    const hasta = iso(ultimo - ((dia(ultimo) - 4 + 7) % 7 - 3) * DIA_MS);
    const corta = (f) => formatoFecha(f).slice(0, 5);
    return { desde, hasta, texto: `${corta(desde)} al ${corta(hasta)}` };
  }

  const NUM_MES = {};
  [
    'enero ene january jan', 'febrero feb february', 'marzo mar march', 'abril abr april apr', 'mayo may', 'junio jun june',
    'julio jul july', 'agosto ago august aug', 'septiembre setiembre sep sept set september', 'octubre oct october',
    'noviembre nov november', 'diciembre dic december dec',
  ].forEach((nombres, i) => nombres.split(' ').forEach(n => { NUM_MES[n] = i + 1; }));

  const DIA_COMPLETO = /^(lunes|martes|miercoles|jueves|viernes|sabado|domingo|monday|tuesday|wednesday|thursday|friday|saturday|sunday)\b[,.]?\s*/;
  const DIA_CORTO = /^(lun|mar|mie|jue|vie|sab|dom|mon|tue|tues|wed|thu|thur|thurs|fri|sat|sun)(?:[.,]\s*|\s+)(?=[a-z0-9])/;

  // Texto ya normalizado → [día, mes, año escrito o undefined], sin revisar que exista
  function partesFecha(s) {
    let x = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/.exec(s);
    if (x) return [+x[3], +x[2], x[1]];
    x = /^(\d{1,2})([-/.])(\d{1,2})(?:\2(\d{4}|\d{2}))?$/.exec(s);
    if (x) return x[2] === '.' && !x[4] ? null : [+x[1], +x[3], x[4]]; // "27.12" no se toma como fecha
    // 27-dic · 29 de diciembre de 2025
    x = /^(\d{1,2})(?:\s+de\s+|[\s\-/.]+)([a-z]+)\.?(?:(?:\s+del?\s+|[\s\-/.,]+)(\d{4}|\d{2}))?$/.exec(s);
    if (x) return NUM_MES[x[2]] ? [+x[1], NUM_MES[x[2]], x[3]] : null;
    // December 29, 2025
    x = /^([a-z]+)\.?[\s-]+(\d{1,2})(?:st|nd|rd|th)?(?:[,\s-]+(\d{4}|\d{2}))?$/.exec(s);
    if (x) return NUM_MES[x[1]] ? [+x[2], NUM_MES[x[1]], x[3]] : null;
    return null;
  }

  // ref: hoy ('AAAA-MM-DD') o el mes que se está viendo ('AAAA-MM', cuenta su último día)
  function utcReferencia(ref) {
    const x = /^(\d{4})-(\d{2})$/.exec(String(ref || ''));
    if (x) return Date.UTC(+x[1], +x[2], 0);
    const t = utcDe(ref);
    return t === null ? utcDe(diaLocal(Date.now())) : t;
  }

  // Sin año: el más cercano a la referencia que no quede más de 31 días adelante de ella ni de hoy
  // (así en enero "29/12" es del año pasado, a fin de diciembre "02/01" es del que entra, y viendo
  // un mes anterior la fecha de hoy no se va un año atrás)
  function anioProbable(m, d, ref, hoy) {
    const base = utcReferencia(ref);
    // Una ref con día ya es "hoy"; si solo es el mes que se ve, hoy sale del reloj
    const actual = utcDe(hoy || (/^\d{4}-\d{2}$/.test(String(ref || '')) ? diaLocal(Date.now()) : ''));
    const tope = Math.max(base, actual || 0) + 31 * DIA_MS;
    const anio = new Date(base).getUTCFullYear();
    const posibles = [anio + 1, anio, anio - 1].map(a => fechaISO(a, m, d)).filter(iso => iso && utcDe(iso) <= tope);
    return posibles.sort((a, b) => Math.abs(utcDe(a) - base) - Math.abs(utcDe(b) - base))[0] || null;
  }

  // 27/12 · 27/12/2026 · 27-dic · las fechas largas de Excel. Numéricas siempre día/mes.
  function leerFecha(texto, ref, hoy) {
    const s = norm(texto)
      .replace(/\s+\d{1,2}:\d{2}(:\d{2})?(\s*[ap]\.? ?m\.?)?$/, '') // Excel a veces agrega la hora
      .replace(DIA_COMPLETO, '');
    // El día abreviado se quita solo si hace falta: "mar 3, 2026" es marzo, "mar 3/03" es martes
    const partes = partesFecha(s) || partesFecha(s.replace(DIA_CORTO, ''));
    if (!partes) return null;
    const [d, m, a] = partes;
    if (a === undefined) return anioProbable(m, d, ref, hoy);
    return fechaISO(a.length === 2 ? 2000 + +a : +a, m, d);
  }

  function formatoFecha(iso) {
    const x = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
    return x ? `${x[3]}/${x[2]}/${x[1]}` : String(iso || '');
  }

  // ---------- Montos ----------
  const redondear = (n) => (Math.sign(n) * Math.round((Math.abs(n) + Number.EPSILON) * 100) / 100) || 0;

  // → número · null si está vacío · NaN si no se entiende. "$ -" (cero de contabilidad) es 0.
  // Mismas reglas que el importador: "1.500" no se adivina (¿mil quinientos o uno y medio?).
  function leerMonto(v) {
    if (typeof v === 'number') return Number.isFinite(v) ? redondear(v) : NaN;
    let s = limpio(v).replace(/\s*(MXN|M\.N\.)$/i, '').replace(/^MXN\s*/i, '');
    if (!s) return null;
    let signo = 1;
    s = s.replace(/^\$\s*/, '');
    if (/^[-–—]$/.test(s)) return 0;
    const parentesis = /^\((.*)\)$/.exec(s);
    if (parentesis) { signo = -1; s = parentesis[1].trim(); }
    if (s.startsWith('-')) { signo = -signo; s = s.slice(1).trim(); }
    s = s.replace(/^\$\s*/, '');
    if (s.startsWith('-')) { signo = -signo; s = s.slice(1).trim(); }
    let n = null;
    if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s)) n = s.replace(/,/g, '');
    else if (/^\d{1,3}(\.\d{3})+,\d{1,2}$/.test(s) || /^\d{1,3}(\.\d{3}){2,}$/.test(s)) n = s.replace(/\./g, '').replace(',', '.');
    else if (/^\d+,\d{1,2}$/.test(s)) n = s.replace(',', '.');
    else if (/^(\d+(\.\d*)?|\.\d+)$/.test(s) && !/^[1-9]\d{0,2}\.\d{3}$/.test(s)) n = s;
    return n === null ? NaN : redondear(signo * Number(n));
  }

  // 1500.5 → "1,500.50" (sin $)
  function formatoMonto(v) {
    if (v === null || v === undefined || v === '' || !Number.isFinite(Number(v))) return '';
    const n = redondear(Number(v));
    const [entero, decimales] = Math.abs(n).toFixed(2).split('.');
    return (n < 0 ? '-' : '') + entero.replace(/\B(?=(\d{3})+$)/g, ',') + '.' + decimales;
  }

  // ---------- Renglones ----------
  const renglonNuevo = (parcial) => ({ fecha: '', concepto: '', tipo: '', area: '', responsable: '', ingreso: '', egreso: '', ...parcial });
  const estaVacio = (renglon) => !renglon || CAMPOS.every(k => !limpio(renglon[k]));

  // ---------- Pegado desde Excel ----------
  // Lo pegado trae varias celdas (si es una sola, el campo de texto la recibe como siempre)
  const esBloque = (texto) => /[\t\r\n]/.test(String(texto || '').replace(/[\r\n]+$/, ''));

  // Excel encierra entre comillas las celdas de varias líneas y dobla las comillas de adentro.
  // Si no tiene ese aspecto, las comillas son parte del texto (Tubo 1/2", "Especial").
  function celdaEntreComillas(s, i) {
    let valor = '';
    for (let j = i + 1; j < s.length; j++) {
      if (s[j] === '\t') return null;
      if (s[j] !== '"') { valor += s[j]; continue; }
      if (s[j + 1] === '"') { valor += '"'; j++; continue; }
      const cierra = j + 1 >= s.length || s[j + 1] === '\t' || s[j + 1] === '\n';
      return cierra && valor.includes('\n') ? { valor, fin: j + 1 } : null;
    }
    return null;
  }

  function partirTabla(texto) {
    const s = String(texto == null ? '' : texto).replace(/\r\n?/g, '\n');
    const filas = [];
    let fila = [], i = 0;
    while (i < s.length) {
      let valor = null;
      const comillas = s[i] === '"' && celdaEntreComillas(s, i);
      if (comillas) { valor = comillas.valor; i = comillas.fin; }
      else {
        let j = i;
        while (j < s.length && s[j] !== '\t' && s[j] !== '\n') j++;
        valor = s.slice(i, j); i = j;
      }
      fila.push(limpio(valor));
      if (s[i] === '\t') { i++; if (i === s.length) fila.push(''); }
      else { i++; filas.push(fila); fila = []; }
    }
    if (fila.length) filas.push(fila);
    return filas;
  }

  const ENCABEZADOS = {
    mes: 'mes', semana: 'semana', fecha: 'fecha', concepto: 'concepto', descripcion: 'concepto', tipo: 'tipo', categoria: 'tipo',
    area: 'area', responsable: 'responsable', ingreso: 'ingreso', ingresos: 'ingreso', egreso: 'egreso', egresos: 'egreso',
    gasto: 'egreso', gastos: 'egreso',
  };

  // Si copiaron también los títulos, ellos mandan el orden de las columnas
  function leerEncabezado(fila, pedida) {
    const nombres = fila.map(c => ENCABEZADOS[norm(c)] || '');
    const llenas = fila.filter(Boolean).length;
    const conocidas = nombres.filter(Boolean).length;
    const es = conocidas >= 3 || (conocidas === llenas && (conocidas >= 2 || nombres.includes(pedida)));
    return es ? nombres : null;
  }

  // Parece fecha aunque sea imposible (31/02): sirve para ubicar la columna FECHA
  const pareceFecha = (s, ref) => !!s && (leerFecha(s, ref) !== null || /^\d{1,2}[/-]\d{1,2}([/-](\d{4}|\d{2}))?$/.test(s));

  // En qué columna empieza el bloque: se puede haber copiado con o sin MES y SEMANA
  function alinear(tabla, pedida, ancho, ref) {
    const votos = [0, 0, 0];
    for (const fila of tabla) {
      const k = [0, 1, 2].find(i => pareceFecha(fila[i], ref));
      if (k !== undefined) votos[k]++;
    }
    const mayor = Math.max(...votos);
    if (mayor > 0) {
      // En CONCEPTO dice "Escribe o pega aquí": un bloque que empieza con fechas va desde FECHA
      if (pedida === 3 && ancho >= 2 && votos[0] > tabla.length / 2) return 2;
      // Pegado parcial a la derecha de FECHA: solo se realinea si el bloque ni siquiera cabe
      return (pedida <= 2 || ancho > COLUMNAS.length - pedida) ? 2 - votos.indexOf(mayor) : pedida;
    }
    if (pedida <= 2) {
      if (tabla.some(f => NUM_MES[norm(f[0])])) return 0;
      if (tabla.some(f => /^semana\s*\d/i.test(f[0] || ''))) return 1;
      if (ancho >= COLUMNAS.length) return 0;
      if (ancho === CAMPOS.length) return 2;
    }
    return pedida;
  }

  function celdaPegada(campo, valor, ref) {
    if (campo === 'fecha') {
      const iso = leerFecha(valor, ref);
      return iso ? formatoFecha(iso) : valor; // lo que no se entiende se deja para corregirlo
    }
    if (campo === 'ingreso' || campo === 'egreso') {
      const n = leerMonto(valor);
      if (n === null || n === 0) return '';
      return Number.isNaN(n) ? valor : formatoMonto(n);
    }
    return valor;
  }

  // columna: en la que está parada la persona. Devuelve renglones completos; `columnas` dice
  // cuáles venían en lo pegado (para no borrar las demás si se pega sobre un renglón).
  function leerPegado(texto, { columna = 'fecha', ref } = {}) {
    const nada = { columnas: [], renglones: [], encabezado: false };
    const tabla = partirTabla(texto).filter(f => f.some(Boolean));
    if (!tabla.length) return nada;
    const pedida = Math.max(0, COLUMNAS.indexOf(ENCABEZADOS[norm(columna)] || 'fecha'));
    const titulos = leerEncabezado(tabla[0], COLUMNAS[pedida]);
    if (titulos) tabla.shift();
    const ancho = Math.max(0, ...tabla.map(f => f.length));
    const mapa = titulos || COLUMNAS.slice(alinear(tabla, pedida, ancho, ref));
    const renglones = tabla.map(fila => {
      const r = renglonNuevo();
      mapa.forEach((campo, i) => { if (CAMPOS.includes(campo) && i < fila.length) r[campo] = celdaPegada(campo, fila[i], ref); });
      return r;
    }).filter(r => !estaVacio(r));
    if (!renglones.length) return nada;
    return { columnas: mapa.slice(0, ancho).filter(c => CAMPOS.includes(c)), renglones, encabezado: !!titulos };
  }

  // ---------- Validación ----------
  const sinTipo = (categoria) => !limpio(categoria) || norm(categoria) === 'sin categoria';

  function buscarCategoria(cats, texto, lado) {
    const vivas = (cats || []).filter(c => c && !c.deleted && c.nombre && c.nombre !== TRASPASO);
    let halladas = vivas.filter(c => limpio(c.nombre).toUpperCase() === texto.toUpperCase());
    if (!halladas.length) halladas = vivas.filter(c => norm(c.nombre) === norm(texto));
    if (!halladas.length) return { error: `«${texto}» no está en las categorías` };
    const cat = lado ? halladas.find(c => c.tipo === lado) : halladas[0];
    if (cat) return { nombre: cat.nombre };
    return {
      error: halladas[0].tipo === 'INGRESO'
        ? `«${halladas[0].nombre}» es de ingresos: va en INGRESOS`
        : `«${halladas[0].nombre}» es de gastos: va en EGRESOS`,
    };
  }

  // original: el movimiento que se está corrigiendo (lo que no se tocó no se vuelve a exigir)
  // → { ok, errores: {campo: texto}, avisos: {campo: texto}, faltaTipo, datos | null }
  function validarRenglon(renglon, { cats, ref, original } = {}) {
    const r = renglon || {};
    const errores = {}, avisos = {};

    const fecha = leerFecha(r.fecha, ref);
    if (!fecha) errores.fecha = limpio(r.fecha) ? 'Fecha no válida' : 'Falta la fecha';

    const concepto = limpio(r.concepto);
    if (!concepto) errores.concepto = 'Falta el concepto';

    const montos = { ingreso: leerMonto(r.ingreso), egreso: leerMonto(r.egreso) };
    for (const [campo, n] of Object.entries(montos)) {
      if (Number.isNaN(n)) errores[campo] = 'No se entiende la cantidad (ejemplo: 1,500.00)';
      else if (n < 0) errores[campo] = 'La cantidad no puede ser negativa';
    }
    let lado = '';
    if (!errores.ingreso && !errores.egreso) {
      if (montos.ingreso > 0 && montos.egreso > 0) errores.egreso = 'Solo una cantidad: ingreso o egreso';
      else if (montos.ingreso > 0) lado = 'INGRESO';
      else if (montos.egreso > 0) lado = 'GASTO';
      else errores.ingreso = 'Falta la cantidad';
    }

    const escrita = limpio(r.tipo);
    let categoria = '';
    if (original && (!lado || lado === original.tipo) && norm(escrita) === norm(movARenglon(original).tipo)) {
      categoria = original.categoria || '';
    } else if (escrita) {
      const cat = buscarCategoria(cats, escrita, lado);
      if (cat.error) errores.tipo = cat.error; else categoria = cat.nombre;
    }
    const faltaTipo = !errores.tipo && sinTipo(categoria);
    if (faltaTipo) avisos.tipo = 'Falta tipo';

    const ok = Object.keys(errores).length === 0;
    const texto = (k) => limpio(r[k] === undefined && original ? original[k] : r[k]);
    return {
      ok, errores, avisos, faltaTipo,
      datos: ok ? {
        fecha, tipo: lado, categoria, concepto,
        monto: lado === 'INGRESO' ? montos.ingreso : montos.egreso,
        area: texto('area'), responsable: texto('responsable'),
      } : null,
    };
  }

  // ---------- Renglón <-> movimiento ----------
  function movARenglon(mov) {
    const cantidad = formatoMonto(mov.monto);
    return {
      fecha: formatoFecha(mov.fecha),
      concepto: mov.concepto || '',
      tipo: mov.categoria === TRASPASO ? 'TRASPASO' : (sinTipo(mov.categoria) ? '' : mov.categoria),
      area: mov.area || '',
      responsable: mov.responsable || '',
      ingreso: mov.tipo === 'INGRESO' ? cantidad : '',
      egreso: mov.tipo === 'GASTO' ? cantidad : '',
    };
  }

  // Pasar por un renglón sin cambiarlo no debe volver a guardarlo
  function huboCambios(renglon, original) {
    if (!original) return !estaVacio(renglon);
    const antes = movARenglon(original);
    return CAMPOS.some(k => renglon && renglon[k] !== undefined && limpio(renglon[k]) !== limpio(antes[k]));
  }

  function metodoDeCaja(caja) {
    const tipo = caja && caja.tipo;
    if (tipo === 'BANCO') return 'TRANSFERENCIA';
    if (tipo === 'CREDITO' || tipo === 'TARJETA') return 'TARJETA';
    return 'EFECTIVO';
  }

  // 'm' + milisegundos, como la captura normal: de ahí sale cuándo se capturó (el servidor no
  // devuelve created_at de las altas). El consecutivo evita choques al guardar muchos juntos.
  let consecutivo = 0;
  function nuevoId(ahora) {
    consecutivo = (consecutivo + 1) % 1296;
    return 'm' + (ahora || Date.now()) + consecutivo.toString(36).padStart(2, '0') + Math.random().toString(36).slice(2, 8);
  }

  // → el movimiento listo para saveMov, o null si el renglón no es válido (ver validarRenglon).
  // Con `original` solo cambia lo que se tocó: id, src, caja, método, usuario, notas, dueño,
  // afecta_saldo, etc. se conservan. Sin `original` es un alta en `caja`. No revisa permisos.
  function renglonAMov(renglon, { original, caja, user, cats, ref, ahora } = {}) {
    const v = validarRenglon(renglon, { cats, ref, original });
    if (!v.ok) return null;
    const { fecha, tipo, categoria, concepto, monto, area, responsable } = v.datos;
    if (original) {
      const mov = { ...original, fecha, tipo };
      if (categoria !== (original.categoria || '')) mov.categoria = categoria;
      for (const [k, valor] of Object.entries({ concepto, area, responsable })) {
        if (valor !== limpio(original[k])) mov[k] = valor;
      }
      // La celda muestra 2 decimales: si no se tocó, se queda el monto exacto que tenía
      if (monto !== redondear(Number(original.monto) || 0)) mov.monto = monto;
      return mov;
    }
    if (!caja || !caja.id) return null;
    const momento = ahora || Date.now();
    const mov = {
      id: nuevoId(momento), fecha, tipo, categoria, concepto, monto,
      metodo: metodoDeCaja(caja), caja: caja.id, usuario: (user && user.nombre) || '', notas: '',
      src: 'manual', created_at: momento, area, responsable,
    };
    if (user && user.id) mov.user_id = user.id;
    return mov;
  }

  // ---------- Saldo y envío ----------
  // La regla de la captura normal: un gasto que deja en negativo una caja que no lo permite se
  // confirma. saldo = el actual de la caja; nuevos = lo que se va a guardar en ella; originales =
  // cómo estaban los que se corrigen. → { disponible, gasto } o null
  function faltaSaldo(caja, saldo, nuevos, originales = []) {
    if (!caja || caja.permite_negativo) return null;
    const centavos = (n) => Math.round((Number(n) || 0) * 100);
    const actual = centavos(saldo);
    let disponible = actual, gasto = 0;
    for (const m of originales) disponible += (m.tipo === 'GASTO' ? 1 : -1) * centavos(m.monto);
    for (const m of nuevos) {
      if (m.tipo === 'GASTO') gasto += centavos(m.monto); else disponible += centavos(m.monto);
    }
    const queda = disponible - gasto;
    // Solo si el cambio baja el saldo: corregir el texto de un gasto ya guardado no pregunta nada
    return gasto && queda < 0 && queda < actual ? { disponible: disponible / 100, gasto: gasto / 100 } : null;
  }

  // Cuántos de estos movimientos siguen en la cola, sin llegar al servidor
  function sinEnviar(cola, movs) {
    const ids = new Set((cola || []).map(op => op.body && op.body.id));
    return (movs || []).filter(m => ids.has(m.id)).length;
  }

  // ---------- Solo lectura ----------
  const MOTIVOS = {
    'TRASPASO': 'Es un traspaso entre cuentas: se maneja en Cajas.',
    'VENTAS': 'Viene de Ventas: se corrige en ese módulo.',
    'NÓMINA': 'Viene de Nómina: se corrige en ese módulo.',
    'PRÉSTAMOS': 'Es un préstamo a personal: se corrige en Nómina.',
    'VIÁTICOS': 'Viene de Viáticos: se corrige en ese módulo.',
    'COMPRAS': 'Viene de Compras: se corrige en ese módulo.',
    'CXP': 'Es un pago de Cuentas por pagar: se corrige en ese módulo.',
    'NO AFECTA SALDO': 'No mueve el saldo de la caja (ya se descontó del efectivo entregado).',
    'OTRO MÓDULO': 'Lo creó otra parte del sistema.',
    'SOLO LECTURA': 'Tu rol solo puede consultar.',
    'DE OTRA PERSONA': 'Lo capturó otra persona: solo puedes corregir lo tuyo.',
  };
  const A_MANO = ['manual', 'import', 'xml', 'recover']; // lo que se puede corregir en la hoja

  function marcaDeModulo(m) {
    const src = m.src || 'manual';
    if (m.transfer_id || m.caja_destino || src === 'transfer' || m.categoria === TRASPASO) return 'TRASPASO';
    if (src.startsWith('venta')) return 'VENTAS';
    // El cierre de comisiones mensuales guarda como 'manual': se reconoce por su id
    if (src === 'nomina' || String(m.id || '').startsWith('m-cm-')) return 'NÓMINA';
    if (src === 'prestamo' || src === 'abono-prestamo') return 'PRÉSTAMOS';
    if (src.startsWith('viatico')) return 'VIÁTICOS';
    if (m.orden_id || src.startsWith('compra')) return 'COMPRAS';
    if (m.cxp_id || m.abono_id || src === 'cxp') return 'CXP';
    if (m.afecta_saldo === 0 || m.afecta_saldo === false) return 'NO AFECTA SALDO';
    return A_MANO.includes(src) ? '' : 'OTRO MÓDULO';
  }

  // mov vacío = renglón en blanco (alta). sinServidor: modo local sin usuarios.
  // → { editable, marca, motivo }
  function revisarEdicion(mov, user, { sinServidor } = {}) {
    const no = (marca) => ({ editable: false, marca, motivo: MOTIVOS[marca] });
    const modulo = mov ? marcaDeModulo(mov) : '';
    if (modulo) return no(modulo);
    if (!user) return sinServidor ? { editable: true, marca: '', motivo: '' } : no('SOLO LECTURA');
    if (!permisos().puede(user.rol, 'movimientos')) return no('SOLO LECTURA');
    if (mov && !permisos().puedeEditarMov(user, mov)) return no('DE OTRA PERSONA');
    return { editable: true, marca: '', motivo: '' };
  }

  // ---------- Posibles repetidos ----------
  const claveRepetido = (m) => [m.caja, m.fecha, m.tipo, Math.round((Number(m.monto) || 0) * 100), norm(m.concepto || m.categoria)].join('|');

  // Uno por candidato (movimiento o null): null · {origen:'sistema', mov} · {origen:'lote', indice}.
  // Como el importador: cada movimiento guardado solo se empareja una vez.
  function marcarRepetidos(candidatos, movs) {
    const guardados = new Map();
    for (const m of movs || []) {
      if (m.deleted) continue;
      const k = claveRepetido(m);
      if (!guardados.has(k)) guardados.set(k, []);
      guardados.get(k).push(m);
    }
    const primeros = new Map();
    return (candidatos || []).map((c, i) => {
      if (!c) return null;
      const k = claveRepetido(c);
      const libres = guardados.get(k) || [];
      const j = libres.findIndex(m => m.id !== c.id);
      const antes = primeros.get(k);
      if (antes === undefined) primeros.set(k, i);
      if (j >= 0) return { origen: 'sistema', mov: libres.splice(j, 1)[0] };
      return antes === undefined ? null : { origen: 'lote', indice: antes };
    });
  }

  // ---------- Sugerencia y aporte ----------
  // Cuándo se capturó: created_at, o el que va en el id, o la última edición
  function momentoCaptura(mov) {
    if (Number(mov.created_at) > 0) return Number(mov.created_at);
    const x = /^m(\d{13})/.exec(String(mov.id || ''));
    return x ? Number(x[1]) : (Number(mov.updated_at) || 0);
  }

  // El ÁREA de la última vez que se usó ese TIPO
  function areaSugerida(tipo, movs) {
    const buscado = norm(tipo);
    if (!buscado) return '';
    let ultimo = null;
    for (const m of movs || []) {
      if (m.deleted || !limpio(m.area) || norm(m.categoria) !== buscado) continue;
      if (!ultimo || m.fecha > ultimo.fecha || (m.fecha === ultimo.fecha && momentoCaptura(m) > momentoCaptura(ultimo))) ultimo = m;
    }
    return ultimo ? limpio(ultimo.area) : '';
  }

  // "Tu trabajo de hoy": lo que la persona capturó hoy (a mano, no lo que generan los módulos)
  function aporteDelDia(movs, user, hoy) {
    const dia = hoy || diaLocal(Date.now());
    const suyos = (movs || []).filter(m => !m.deleted && (!user || m.user_id === user.id)
      && (m.src || 'manual') === 'manual' && !marcaDeModulo(m) && diaLocal(momentoCaptura(m)) === dia);
    const idsSinTipo = suyos.filter(m => sinTipo(m.categoria)).map(m => m.id);
    return { capturados: suyos.length, faltanTipo: idsSinTipo.length, ids: suyos.map(m => m.id), idsSinTipo };
  }

  const api = {
    COLUMNAS, CAMPOS, MESES,
    mesSemana, rangoMes, leerFecha, formatoFecha, leerMonto, formatoMonto,
    renglonNuevo, estaVacio, esBloque, leerPegado, validarRenglon,
    movARenglon, renglonAMov, huboCambios, metodoDeCaja, nuevoId,
    revisarEdicion, marcarRepetidos, momentoCaptura, areaSugerida, aporteDelDia, faltaSaldo, sinEnviar,
  };
  if (enNode) module.exports = api;
  else root.KBotHoja = api;
})(typeof window !== 'undefined' ? window : this);
