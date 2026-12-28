// hoja-view.jsx — Hoja de caja: se ve y se maneja como su Excel. La lógica (fechas, montos,
// pegado, validación, permisos, repetidos) vive en hoja.js; aquí solo está la pantalla.
//
// Para no perder nunca lo escrito, cada tecla queda en un "borrador" guardado en este equipo
// (localStorage). Un borrador de un movimiento ya guardado recuerda solo las celdas que se
// tocaron: lo demás sigue mostrando lo que llegue por sincronización.
(function () {
  const { useState, useEffect, useMemo, useRef, useLayoutEffect } = React;

  const TITULOS = {
    mes: 'MES', semana: 'SEMANA', fecha: 'FECHA', concepto: 'CONCEPTO', tipo: 'TIPO',
    area: 'ÁREA', responsable: 'RESPONSABLE', ingreso: 'INGRESOS', egreso: 'EGRESOS',
  };
  const LETRAS = 'ABCDEFGHI';
  const CON_LISTA = ['tipo', 'area', 'responsable'];
  const CLAVE_CAJA = 'kbot_hoja_caja';

  const norm = (v) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
  const claveNueva = () => 'n-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  const esMonto = (col) => col === 'ingreso' || col === 'egreso';

  // 'AAAA-MM-DD' en la hora local
  const hoyISO = () => {
    const d = new Date();
    return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  };

  // Los borradores son de cada persona: nadie ve lo pendiente de otra en el mismo equipo
  function leerStore(clave) {
    try {
      const x = JSON.parse(localStorage.getItem(clave) || '{}');
      if (!x || typeof x !== 'object' || Array.isArray(x)) return {};
      Object.keys(x).forEach(k => { if (!x[k] || !x[k].cambios) delete x[k]; });
      return x;
    } catch (_) { return {}; }
  }

  // ---------- Meses (la regla de semana es la de hoja.js) ----------
  const mesDeMov = (H, m) => {
    const s = H.mesSemana(String(m.fecha || '').slice(0, 10));
    return s ? s.clave : '';
  };
  const nombreMes = (H, clave) => {
    const [a, m] = clave.split('-');
    return `${H.MESES[+m - 1]} ${a}`;
  };
  const moverMes = (clave, pasos) => {
    const [a, m] = clave.split('-').map(Number);
    return new Date(Date.UTC(a, m - 1 + pasos, 1)).toISOString().slice(0, 7);
  };

  function Hoja({ movs = [], cats = [], cajas = [], user, misCajas = [], saldoCaja, esTraspaso, onSave, onDelete }) {
    const H = window.KBotHoja;
    const sinServidor = !(window.KBotAPI && window.KBotAPI.enabled());
    const opcPermiso = { sinServidor };
    const permisoAlta = H.revisarEdicion(null, user, opcPermiso);
    const puedeCapturar = permisoAlta.editable;
    const puedeBorrar = !!user && (user.rol === 'admin' || user.rol === 'gerente');
    const claveStore = 'kbot_hoja_borradores_' + ((user && user.id) || 'local');

    // Cajas que la persona puede usar (misma regla que la captura normal)
    const cajasUso = cajas
      .filter(c => !c.deleted && !c.archivada && (!user || user.rol === 'admin' || user.rol === 'gerente'
        || !misCajas || !misCajas.length || misCajas.includes(c.id)))
      .sort((a, b) => (a.orden ?? 0) - (b.orden ?? 0));

    const [cajaElegida, setCajaElegida] = useState(() => {
      try { return localStorage.getItem(CLAVE_CAJA) || ''; } catch (_) { return ''; }
    });
    const caja = cajasUso.find(c => c.id === cajaElegida)
      || cajasUso.find(c => c.id === 'caja-principal') || cajasUso[0] || null;
    const cajaId = caja ? caja.id : '';

    const [mes, setMes] = useState(() => H.mesSemana(hoyISO()).clave);
    const [activo, setActivo] = useState(null);      // { id: renglón, col: columna }
    const [lista, setLista] = useState(null);        // autocompletar abierto
    const [aviso, setAviso] = useState(null);
    const [blancaId, setBlancaId] = useState(claveNueva);
    const [guardandoLote, setGuardandoLote] = useState(false);
    const [sinDisco, setSinDisco] = useState(false);
    const [borradores, setBorradores] = useState(() => {
      const d = leerStore(claveStore);
      Object.values(d).forEach(b => { b.guardando = false; }); // tras recargar no hay nada en vuelo
      return d;
    });

    const activoRef = useRef(null);
    const borradoresRef = useRef(borradores);
    const colInicio = useRef('fecha');   // como Excel: Enter regresa a la columna donde empezó el Tab
    const conFoco = useRef(false);
    const hojaRef = useRef(null);
    const scrollRef = useRef(null);
    const listaRef = useRef(null);
    const loteRef = useRef(false);
    const montada = useRef(true);
    const borradas = useRef(new Set()); // ids cuyo borrado se pidió desde esta hoja
    const filasRef = useRef([]);
    // Lo último que llegó de la app, para lo que corre después (guardar, salir de la pantalla)
    const ultimo = useRef(null);
    ultimo.current = { movs, cats, cajas, cajasUso, user, onSave, saldoCaja, mes };

    useEffect(() => { if (cajaId && !cajaElegida) setCajaElegida(cajaId); }, [cajaId, cajaElegida]);

    // ---------- Borradores ----------
    // Único punto que los cambia: memoria primero y luego disco, solo las claves tocadas
    // (así no se pisa lo que otra pestaña tenga pendiente)
    function escribirStore(cambios) {
      const aplicar = (destino) => {
        for (const [id, b] of Object.entries(cambios)) { if (b) destino[id] = b; else delete destino[id]; }
        return destino;
      };
      borradoresRef.current = aplicar({ ...borradoresRef.current });
      setBorradores(borradoresRef.current);
      try {
        localStorage.setItem(claveStore, JSON.stringify(aplicar(leerStore(claveStore))));
        setSinDisco(false);
      } catch (_) { setSinDisco(true); }
    }
    const poner = (id, b) => escribirStore({ [id]: b });

    const renglonDe = (f) => {
      if (f.b && f.b.nuevo) return { ...H.renglonNuevo(), ...f.b.cambios };
      if (f.mov) return { ...H.movARenglon(f.mov), ...(f.b ? f.b.cambios : null) };
      if (f.b) return { ...f.b.base, ...f.b.cambios }; // su movimiento ya no existe
      return H.renglonNuevo();
    };

    const permisoDe = (f) => {
      if (f.b && f.b.guardando) return { editable: false, marca: '', motivo: 'Guardando…' };
      return f.mov ? H.revisarEdicion(f.mov, user, opcPermiso) : permisoAlta;
    };

    function escribir(f, valores) {
      let b = borradoresRef.current[f.id];
      if (b && b.guardando) return;
      borradas.current.delete(f.id);
      if (b) b = { ...b, cambios: { ...b.cambios, ...valores }, error: '', sinSaldo: false };
      else if (f.mov) b = { id: f.id, nuevo: false, caja: f.mov.caja, base: H.movARenglon(f.mov), cambios: { ...valores }, ref: mes, orden: Date.now() };
      // El id del movimiento nace con el renglón: guardarlo dos veces no lo duplica
      else b = { id: f.id, movId: H.nuevoId(), nuevo: true, origen: 'manual', caja: cajaId, cambios: { ...valores }, ref: mes, orden: Date.now() };
      if ('area' in valores) b.areaPropuesta = false;
      poner(f.id, b);
      if (f.blanca) setBlancaId(claveNueva()); // el renglón usado pasa a pendiente y abajo queda otro en blanco
    }

    // Al dejar una celda: fecha y cantidades quedan con formato y el TIPO propone el ÁREA
    function normalizar(id, col) {
      const b = borradoresRef.current[id];
      if (!b || b.guardando || !(col in b.cambios)) return;
      const { movs, cats } = ultimo.current;
      const cambios = { ...b.cambios };
      let v = String(cambios[col] || '').trim();
      if (col === 'fecha') {
        const iso = H.leerFecha(v, b.ref);
        if (iso) v = H.formatoFecha(iso);
      } else if (esMonto(col)) {
        const n = H.leerMonto(v);
        if (n === null) v = '';
        else if (!Number.isNaN(n)) v = H.formatoMonto(n);
      } else if (col === 'tipo' && v) {
        const c = cats.find(x => !x.deleted && x.nombre !== '__TRANSFERENCIA__' && norm(x.nombre) === norm(v));
        if (c) v = c.nombre;
      }
      cambios[col] = v;
      let areaPropuesta = !!b.areaPropuesta;
      if (col === 'tipo') {
        const mov = movs.find(m => m.id === id);
        const antes = b.nuevo ? H.renglonNuevo() : (mov ? H.movARenglon(mov) : b.base);
        const area = 'area' in cambios ? cambios.area : antes.area;
        if (!area || areaPropuesta) {
          const sugerida = H.areaSugerida(v, movs);
          if (sugerida) { cambios.area = sugerida; areaPropuesta = true; }
          else if (areaPropuesta) { cambios.area = antes.area; areaPropuesta = false; }
        }
      }
      if (JSON.stringify(cambios) !== JSON.stringify(b.cambios)) poner(id, { ...b, cambios, areaPropuesta });
    }

    function avisar(nuevo) {
      // Un "Guardado" no tapa un aviso que todavía ofrece recuperar algo
      setAviso(prev => (prev && prev.fn && nuevo.corto ? prev : nuevo));
    }

    // Antes de guardar un gasto, la regla de la captura normal (caja que no permite negativo).
    // → true si no se debe guardar todavía: la persona canceló, o no es momento de preguntarle
    function frenaSaldo(idCaja, nuevos, originales, preguntar) {
      const { cajas, saldoCaja } = ultimo.current;
      const c = cajas.find(x => x.id === idCaja);
      const falta = c && saldoCaja ? H.faltaSaldo(c, saldoCaja(c.id), nuevos, originales) : null;
      if (!falta) return false;
      return !preguntar || !window.confirm(`⚠️ Saldo insuficiente en ${c.nombre}\n\nDisponible: $${H.formatoMonto(falta.disponible)}\nQuieres gastar: $${H.formatoMonto(falta.gasto)}\n\nLa caja no permite saldo negativo.\n\n¿Continuar de todas formas?`);
    }

    // Guardado aquí no es lo mismo que en el servidor: si al intentar enviarlo sigue en la cola
    // (servidor caído con el internet puesto), decirlo
    function revisarEnvio(guardados) {
      if (sinServidor || !navigator.onLine || !guardados.length) return; // sin internet ya lo dice el aviso
      window.KBotAPI.flushQueue().then(() => {
        const n = H.sinEnviar(window.KBotAPI.queueGet(), guardados);
        if (!n || !montada.current) return;
        const falta = (n === 1 ? 'Guardado en este equipo' : `${n} renglones guardados en este equipo`) + '; aún sin llegar al servidor (se envía solo).';
        // Si el aviso todavía ofrece algo (ver, recuperar), se conserva junto con su botón
        setAviso(prev => (prev && prev.fn ? { ...prev, corto: false, texto: `${prev.texto} ${falta}` } : { texto: falta }));
      }).catch(e => console.warn('Hoja de caja: no se pudo revisar el envío', e));
    }

    // → el movimiento guardado, o false
    async function guardar(b, mov) {
      // Sin sesión saveMov escribe solo en este equipo y no lo encola: se queda como borrador
      if (!sinServidor && !window.KBotAPI.token()) return false;
      if (b.movId) mov.id = b.movId; // reintentar, o guardar desde otra pantalla, no duplica
      poner(b.id, { ...b, movId: mov.id, guardando: true, error: '' });
      try {
        await ultimo.current.onSave(mov);
        poner(b.id, null);
        const s = H.mesSemana(mov.fecha);
        if (s && s.clave !== ultimo.current.mes) {
          avisar({ texto: `Guardado en ${nombreMes(H, s.clave)}, semana ${s.semana}.`, accion: 'Ver', fn: () => saltarA(mov.caja, s.clave, mov.id, 'fecha') });
        } else {
          avisar({ texto: !sinServidor && !navigator.onLine ? '✓ Guardado en este equipo; se envía al volver el internet.' : '✓ Guardado', corto: true });
        }
        if (!loteRef.current) revisarEnvio([mov]); // el lote lo revisa todo junto al terminar
        return mov;
      } catch (e) {
        console.warn('Hoja de caja: no se pudo guardar', e);
        poner(b.id, { ...b, movId: mov.id, guardando: false, revisado: true, error: 'No se pudo guardar. Lo escrito sigue aquí: intenta de nuevo.' });
        return false;
      }
    }

    // Se llama al salir de un renglón. forzar = la persona pulsó "Guardar". preguntar = false si se
    // está saliendo de la hoja. saldoVisto = el lote ya preguntó por el saldo.
    function confirmar(id, forzar, { preguntar = true, saldoVisto = false } = {}) {
      const b = borradoresRef.current[id];
      if (!b || b.guardando) return null;
      const { movs, cats, cajasUso, user } = ultimo.current;

      if (!b.nuevo) {
        const mov = movs.find(m => m.id === id && !m.deleted);
        if (!mov) return null; // se borró en otro equipo: se queda pendiente para que la persona decida
        const cambios = {};
        for (const [k, v] of Object.entries(b.cambios)) if (v !== b.base[k]) cambios[k] = v;
        const r = { ...H.movARenglon(mov), ...cambios };
        if (!H.huboCambios(r, mov)) { poner(id, null); return null; }
        const p = H.revisarEdicion(mov, user, opcPermiso);
        const corregido = p.editable ? H.renglonAMov(r, { original: mov, cats, ref: b.ref }) : null;
        if (!corregido) { poner(id, { ...b, cambios, revisado: true, error: p.editable ? '' : p.motivo }); return null; }
        // Lo que ya se frenó por saldo no vuelve a preguntar solo: se confirma con "Guardar"
        if (!saldoVisto && frenaSaldo(mov.caja, [corregido], [mov], preguntar && (forzar || !b.sinSaldo))) {
          poner(id, { ...b, cambios, revisado: true, sinSaldo: true, error: '' });
          return null;
        }
        return guardar({ ...b, cambios }, corregido);
      }

      const r = { ...H.renglonNuevo(), ...b.cambios };
      if (H.estaVacio(r)) { poner(id, null); return null; }
      const destino = cajasUso.find(c => c.id === b.caja);
      const p = H.revisarEdicion(null, user, opcPermiso);
      const alta = p.editable && destino ? H.renglonAMov(r, { caja: destino, user, cats, ref: b.ref }) : null;
      // Lo pegado se guarda con su botón; un posible repetido lo decide la persona
      const espera = !!alta && !forzar && (b.origen === 'pegado'
        || !!H.marcarRepetidos([{ ...alta, id: b.movId || alta.id }], movs)[0]);
      if (!alta || espera) { if (!b.revisado) poner(id, { ...b, revisado: true }); return null; }
      if (!saldoVisto && frenaSaldo(destino.id, [alta], [], preguntar && (forzar || !b.sinSaldo))) {
        poner(id, { ...b, revisado: true, sinSaldo: true });
        return null;
      }
      return guardar(b, alta);
    }

    // ---------- Celda activa ----------
    function irA(sig, preguntar = true) {
      const a = activoRef.current;
      const otraCelda = !a || !sig || sig.id !== a.id || sig.col !== a.col;
      if (a && otraCelda) normalizar(a.id, a.col);
      activoRef.current = sig;
      setActivo(sig);
      if (otraCelda) setLista(null);
      if (!sig) conFoco.current = false;
      if (a && (!sig || sig.id !== a.id)) confirmar(a.id, false, { preguntar });
    }

    function elegirCaja(id) {
      irA(null);
      setCajaElegida(id);
      try { localStorage.setItem(CLAVE_CAJA, id); } catch (_) {}
    }
    function elegirMes(clave) { irA(null); setMes(clave); }

    function saltarA(cajaDestino, mesDestino, id, col) {
      irA(null);
      if (cajaDestino) elegirCaja(cajaDestino);
      if (mesDestino) setMes(mesDestino);
      colInicio.current = col;
      irA({ id, col });
    }

    // Celda de al lado (dCol) o de arriba/abajo (dFila)
    function vecina(a, dFila, dCol) {
      const ids = filasRef.current.map(f => f.id);
      let i = ids.indexOf(a.id);
      if (i < 0) return null;
      let col = a.col;
      if (dCol) {
        let j = H.CAMPOS.indexOf(col);
        if (j < 0) j = dCol > 0 ? -1 : 0; // parado en MES o SEMANA
        j += dCol;
        if (j >= H.CAMPOS.length) { i += 1; j = 0; colInicio.current = H.CAMPOS[0]; }
        else if (j < 0) { i -= 1; j = H.CAMPOS.length - 1; }
        col = H.CAMPOS[j];
      }
      i += dFila;
      return i >= 0 && i < ids.length ? { id: ids[i], col } : null;
    }

    function deshacerRenglon(id) {
      const b = borradoresRef.current[id];
      if (!b || b.guardando) return;
      const col = activoRef.current ? activoRef.current.col : 'fecha';
      if (b.nuevo && b.origen === 'pegado') {
        // Lo pegado vuelve a como se pegó (se quita con su ✕)
        if (!b.inicial || JSON.stringify(b.inicial) === JSON.stringify(b.cambios)) return;
        poner(id, { ...b, cambios: { ...b.inicial }, error: '' });
      } else {
        poner(id, null);
        if (b.nuevo) {
          const sig = { id: blancaId, col };
          activoRef.current = sig; setActivo(sig); setLista(null);
        }
      }
      setAviso({ texto: 'Se deshizo el renglón.', accion: 'Recuperar lo escrito', fn: () => { poner(id, b); saltarA(b.caja, null, id, col); } });
    }

    function quitar(ids) {
      const copia = {};
      ids.forEach(id => { if (borradoresRef.current[id]) copia[id] = borradoresRef.current[id]; });
      if (activoRef.current && ids.includes(activoRef.current.id)) { activoRef.current = null; setActivo(null); setLista(null); }
      escribirStore(Object.fromEntries(ids.map(id => [id, null])));
      setAviso({ texto: ids.length === 1 ? 'Renglón quitado.' : `${ids.length} renglones quitados.`, accion: 'Recuperar', fn: () => escribirStore(copia) });
    }

    // El movimiento de un borrador ya no existe: se puede guardar como renglón nuevo
    function comoNuevo(b) {
      poner(b.id, null);
      const id = claveNueva();
      poner(id, { id, movId: H.nuevoId(), nuevo: true, origen: 'manual', caja: b.caja, cambios: { ...b.base, ...b.cambios }, ref: b.ref, orden: Date.now(), revisado: true });
      confirmar(id, true);
    }

    // ---------- Pegado desde Excel ----------
    function pegar(e) {
      const texto = e.clipboardData && e.clipboardData.getData('text/plain');
      if (!texto || !H.esBloque(texto)) return; // una sola celda: la recibe el campo como siempre
      const a = activoRef.current;
      if (!a || !puedeCapturar || !caja) return;
      e.preventDefault();
      const f = filasRef.current.find(x => x.id === a.id);
      const { columnas, renglones } = H.leerPegado(texto, { columna: a.col, ref: mes });
      if (!renglones.length) { avisar({ texto: 'No se encontró nada que pegar.' }); return; }

      // Una sola fila: llena las celdas de este renglón, como en Excel
      if (renglones.length === 1 && f && permisoDe(f).editable) {
        const valores = {};
        columnas.forEach(c => { valores[c] = renglones[0][c]; });
        escribir(f, valores);
        setLista(null);
        return;
      }

      // Varias filas: quedan pendientes; nunca se escribe encima de algo ya guardado
      const nuevos = {};
      const ahora = Date.now();
      let resto = renglones;
      // El renglón activo solo se aprovecha si está vacío: un pendiente con algo escrito no se pisa
      if (f && !f.mov && (f.blanca || (f.b && f.b.nuevo && !f.b.guardando && H.estaVacio(renglonDe(f))))) {
        const antes = borradoresRef.current[f.id] || { id: f.id, movId: H.nuevoId(ahora), nuevo: true, caja: cajaId, cambios: {}, ref: mes, orden: ahora };
        const cambios = { ...antes.cambios };
        columnas.forEach(c => { cambios[c] = renglones[0][c]; });
        nuevos[f.id] = { ...antes, origen: 'pegado', cambios, inicial: cambios, revisado: true, error: '' };
        resto = renglones.slice(1);
      }
      resto.forEach((r, i) => {
        const id = claveNueva() + '-' + i;
        const cambios = {};
        H.CAMPOS.forEach(c => { if (r[c]) cambios[c] = r[c]; });
        // movId con su milisegundo: al volver del servidor conservan el orden en que se pegaron
        nuevos[id] = { id, movId: H.nuevoId(ahora + 1 + i), nuevo: true, origen: 'pegado', caja: cajaId, cambios, inicial: cambios, ref: mes, orden: ahora + 1 + i, revisado: true };
      });
      escribirStore(nuevos); // antes de salir del renglón, para que ya cuente como pegado
      setBlancaId(claveNueva());
      irA(null);
      setAviso({ texto: `${renglones.length === 1 ? 'Se pegó 1 renglón' : `Se pegaron ${renglones.length} renglones`}. Revísalos y pulsa «Guardar».` });
      setTimeout(() => { if (scrollRef.current) scrollRef.current.scrollTop = scrollRef.current.scrollHeight; }, 0);
    }

    // ---------- Filas que se ven ----------
    const movsPorId = useMemo(() => new Map(movs.filter(m => !m.deleted).map(m => [m.id, m])), [movs]);
    const delMes = useMemo(() => movs
      .filter(m => !m.deleted && m.caja === cajaId && mesDeMov(H, m) === mes)
      .sort((a, b) => String(a.fecha).localeCompare(String(b.fecha))
        || H.momentoCaptura(a) - H.momentoCaptura(b) || String(a.id).localeCompare(String(b.id))),
      [movs, cajaId, mes]);

    const todos = Object.values(borradores);
    const yaGuardado = (b) => !!(b.nuevo && b.movId && movsPorId.has(b.movId));
    const esHuerfano = (b) => !b.nuevo && movs.length > 0 && !movsPorId.has(b.id);
    const pendientes = todos
      .filter(b => b.caja === cajaId && (b.nuevo ? !yaGuardado(b) : esHuerfano(b)))
      .sort((a, b) => a.orden - b.orden);

    const filas = [
      ...delMes.map(m => ({ id: m.id, mov: m, b: borradores[m.id] && !borradores[m.id].nuevo ? borradores[m.id] : null })),
      ...pendientes.map(b => ({ id: b.id, mov: null, b })),
      ...(puedeCapturar && caja ? [{ id: blancaId, mov: null, b: null, blanca: true }] : []),
    ];
    filasRef.current = filas;

    // Errores y posibles repetidos de los renglones nuevos de esta caja
    const revision = new Map();
    {
      const nuevos = pendientes.filter(b => b.nuevo);
      const candidatos = nuevos.map(b => (caja ? H.renglonAMov({ ...H.renglonNuevo(), ...b.cambios }, { caja, user, cats, ref: b.ref }) : null));
      const fechas = new Set(candidatos.filter(Boolean).map(c => c.fecha));
      const repetidos = H.marcarRepetidos(candidatos, fechas.size ? movs.filter(m => fechas.has(m.fecha)) : []);
      nuevos.forEach((b, i) => revision.set(b.id, { valido: !!candidatos[i], rep: repetidos[i] }));
    }
    const porGuardar = !puedeCapturar ? [] : pendientes.filter(b => b.nuevo && !b.guardando && revision.get(b.id).valido
      && !(b.origen === 'manual' && activo && activo.id === b.id));
    const sinRepetir = porGuardar.filter(b => !revision.get(b.id).rep);
    const conError = pendientes.filter(b => b.nuevo && !revision.get(b.id).valido && b.revisado);
    const pegados = pendientes.filter(b => b.nuevo && b.origen === 'pegado' && !b.guardando);

    async function guardarPendientes(lista) {
      if (loteRef.current) return;
      irA(null);
      // Una sola pregunta por todo el lote: uno por uno podrían pasar y juntos dejar la caja en negativo
      const altas = lista.map(x => borradoresRef.current[x.id]).filter(Boolean)
        .map(b => H.renglonAMov({ ...H.renglonNuevo(), ...b.cambios }, { caja, user, cats, ref: b.ref }))
        .filter(Boolean);
      if (frenaSaldo(cajaId, altas, [], true)) { avisar({ texto: 'No se guardó nada: lo pendiente sigue en la hoja.' }); return; }
      loteRef.current = true;
      setGuardandoLote(true);
      const foto = (b) => JSON.stringify(b && b.cambios);
      const pedidos = lista.map(b => [b.id, foto(borradoresRef.current[b.id])]);
      const guardados = [];
      for (const [id, pedido] of pedidos) {
        // El lote sigue aunque se salga de la hoja, pero entonces solo con lo que continúa igual en
        // este equipo: al volver se puede quitar o corregir un pendiente
        if (!montada.current && !sinDisco && foto(leerStore(claveStore)[id]) !== pedido) continue;
        const mov = await confirmar(id, true, { saldoVisto: true });
        if (mov) guardados.push(mov);
      }
      loteRef.current = false;
      setGuardandoLote(false);
      revisarEnvio(guardados);
      const n = guardados.length;
      if (n < 2) return; // con uno solo ya avisó guardar()
      const fuera = guardados.filter(m => mesDeMov(H, m) !== ultimo.current.mes);
      if (!fuera.length) { avisar({ texto: `✓ ${n} renglones guardados.` }); return; }
      // Ya no se ven en este mes: decir a dónde se fueron
      const donde = [...new Set(fuera.map(m => nombreMes(H, mesDeMov(H, m))))].join(', ');
      avisar({
        texto: fuera.length === n ? `✓ ${n} renglones guardados en ${donde}.` : `✓ ${n} renglones guardados, ${fuera.length} de ellos en ${donde}.`,
        accion: 'Ver', fn: () => saltarA(fuera[0].caja, mesDeMov(H, fuera[0]), fuera[0].id, 'fecha'),
      });
    }

    // Todo lo que sigue sin guardar, esté a la vista o no (para avisarlo)
    const sinGuardar = todos.filter(b => !b.guardando && !(activo && activo.id === b.id) && !yaGuardado(b)
      && (b.nuevo ? !H.estaVacio({ ...H.renglonNuevo(), ...b.cambios }) : Object.keys(b.cambios).length > 0));
    // La caja de una corrección es la que tenga hoy el movimiento
    const cajaDe = (b) => (!b.nuevo && movsPorId.get(b.id)?.caja) || b.caja;
    const aLaVista = new Set(filas.map(f => f.id));
    const enOtroLado = sinGuardar.filter(b => !aLaVista.has(b.id) && cajasUso.some(c => c.id === cajaDe(b)));
    // Solo lo nuevo (o sin movimiento) se puede llevar a otra caja
    const sinCaja = cajas.length
      ? sinGuardar.filter(b => (b.nuevo || esHuerfano(b)) && !cajasUso.some(c => c.id === b.caja)) : [];

    // ---------- Resumen y aporte ----------
    const totales = window.KBotClasif.totales(delMes, esTraspaso);
    const saldo = caja && saldoCaja ? saldoCaja(caja.id) : 0;
    const hoy = hoyISO();
    const aporte = useMemo(() => H.aporteDelDia(movs, user, hoy), [movs, user, hoy]);
    const deHoy = new Set(aporte.ids);

    function completarTipo() {
      for (const id of aporte.idsSinTipo) {
        const m = movsPorId.get(id);
        if (m && cajasUso.some(c => c.id === m.caja)) { saltarA(m.caja, mesDeMov(H, m), id, 'tipo'); return; }
      }
    }
    function irAPendiente(b) {
      const m = movsPorId.get(b.id);
      saltarA(cajaDe(b), m ? mesDeMov(H, m) : null, b.id, 'fecha');
    }

    const meses = useMemo(() => {
      const set = new Set([H.mesSemana(hoy).clave]);
      movs.forEach(m => { if (!m.deleted && m.caja === cajaId) { const k = mesDeMov(H, m); if (k) set.add(k); } });
      return set;
    }, [movs, cajaId, hoy]);
    const mesesOrdenados = [...new Set([...meses, mes])].sort().reverse();

    // ---------- Autocompletar ----------
    const opciones = useMemo(() => {
      const usados = (campo) => {
        const vistos = new Map();
        movs.forEach(x => {
          const v = String(x[campo] || '').trim();
          if (!v || x.deleted) return;
          const o = vistos.get(norm(v)) || { valor: v, veces: 0 };
          o.veces++;
          vistos.set(norm(v), o);
        });
        return [...vistos.values()].sort((a, b) => b.veces - a.veces);
      };
      const tipos = new Map();
      cats.filter(c => !c.deleted && c.nombre && c.nombre !== '__TRANSFERENCIA__')
        .forEach(c => tipos.set(c.nombre + '|' + c.tipo, { valor: c.nombre, lado: c.tipo }));
      return {
        tipo: [...tipos.values()].sort((a, b) => a.valor.localeCompare(b.valor)),
        area: usados('area'),
        responsable: usados('responsable'),
      };
    }, [movs, cats]);

    const filaActiva = activo ? filas.find(f => f.id === activo.id) : null;
    const renglonActivo = filaActiva ? renglonDe(filaActiva) : null;
    const permisoActivo = filaActiva ? permisoDe(filaActiva) : null;

    let sugerencias = [];
    let indice = -1;
    if (lista && filaActiva && permisoActivo.editable && CON_LISTA.includes(activo.col)) {
      let base = opciones[activo.col];
      if (activo.col === 'tipo') {
        const lado = H.leerMonto(renglonActivo.ingreso) > 0 ? 'INGRESO' : (H.leerMonto(renglonActivo.egreso) > 0 ? 'GASTO' : '');
        if (lado) base = base.filter(o => o.lado === lado);
      }
      const q = lista.todo ? '' : norm(renglonActivo[activo.col]);
      const empiezan = base.filter(o => norm(o.valor).startsWith(q));
      sugerencias = q ? empiezan.concat(base.filter(o => !empiezan.includes(o) && norm(o.valor).includes(q))).slice(0, 50) : base;
      if (q && sugerencias.length === 1 && norm(sugerencias[0].valor) === q) sugerencias = [];
      // TIPO se completa solo (debe existir); en ÁREA y RESPONSABLE no se cambia lo escrito sin elegirlo
      indice = lista.indice != null ? Math.min(lista.indice, sugerencias.length - 1)
        : (activo.col === 'tipo' && q && empiezan.length ? 0 : -1);
    }

    // La lista flota pegada a su celda (hacia arriba si abajo no cabe)
    function posicion(campo) {
      const c = campo.getBoundingClientRect();
      return c.bottom + 230 > window.innerHeight && c.top > 230
        ? { left: c.left, bottom: window.innerHeight - c.top, minWidth: c.width }
        : { left: c.left, top: c.bottom, minWidth: c.width };
    }
    const abrirLista = (campo, todo) => setLista({ todo, indice: null, estilo: posicion(campo) });

    function elegirSugerencia(o) {
      if (filaActiva) escribir(filaActiva, { [activo.col]: o.valor });
      setLista(null);
    }

    // ---------- Teclado ----------
    function teclas(e) {
      const a = activoRef.current;
      if (!a || e.nativeEvent.isComposing || e.target.tagName === 'BUTTON') return;
      const k = e.key;
      if (sugerencias.length) {
        if (k === 'ArrowDown' || k === 'ArrowUp') {
          e.preventDefault();
          const n = sugerencias.length;
          setLista({ ...lista, indice: k === 'ArrowDown' ? (indice + 1) % n : (indice <= 0 ? n - 1 : indice - 1) });
          return;
        }
        if (k === 'Escape') { e.preventDefault(); setLista(null); return; }
        if ((k === 'Enter' || k === 'Tab') && indice >= 0) elegirSugerencia(sugerencias[indice]);
      }
      if (k === 'Tab') {
        const sig = vecina(a, 0, e.shiftKey ? -1 : 1);
        if (sig) { e.preventDefault(); irA(sig); } // en las orillas de la hoja, Tab sale como siempre
      } else if (k === 'Enter') {
        e.preventDefault();
        const col = H.CAMPOS.includes(colInicio.current) ? colInicio.current : a.col;
        const sig = vecina({ id: a.id, col }, e.shiftKey ? -1 : 1, 0);
        if (sig) irA(sig);
        else { normalizar(a.id, a.col); confirmar(a.id); }
      } else if ((k === 'ArrowDown' || k === 'ArrowUp') && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        if (e.altKey) {
          if (CON_LISTA.includes(a.col) && e.target.tagName === 'INPUT') abrirLista(e.target, true);
          return;
        }
        const sig = vecina(a, k === 'ArrowDown' ? 1 : -1, 0);
        if (sig) { colInicio.current = sig.col; irA(sig); }
      } else if (k === 'Escape') {
        e.preventDefault();
        deshacerRenglon(a.id);
      }
    }

    // ---------- Foco ----------
    const salir = useRef(null);
    salir.current = () => {
      const c = hojaRef.current;
      // Cambiar de ventana no cuenta: el campo sigue siendo el elemento activo
      if (c && !c.contains(document.activeElement) && activoRef.current) irA(null, false);
    };
    const alPerderFoco = () => { conFoco.current = false; setTimeout(() => salir.current(), 0); };

    useLayoutEffect(() => {
      const el = hojaRef.current && hojaRef.current.querySelector('[data-hj-activa]');
      if (!el || document.activeElement === el) return;
      el.focus();
      if (el.select) el.select();
      // Al volver al principio del renglón se ven otra vez MES y SEMANA
      if (activo.col === 'fecha' && scrollRef.current) scrollRef.current.scrollLeft = 0;
    }, [activo && activo.id, activo && activo.col]);

    // Si llegan datos y el renglón cambia de lugar, el navegador suelta el foco: se le regresa
    useLayoutEffect(() => {
      if (!activoRef.current || !conFoco.current) return;
      const el = hojaRef.current && hojaRef.current.querySelector('[data-hj-activa]');
      const ahora = document.activeElement;
      // También cuando la celda seleccionada acaba de volverse editable (terminó de guardarse)
      const soloSeleccion = ahora && ahora.tagName === 'TD' && hojaRef.current.contains(ahora);
      if (el && el !== ahora && (ahora === document.body || soloSeleccion)) el.focus();
    });

    // El renglón activo dejó de verse (cambió de mes o se borró en otro equipo): no se guarda a
    // ciegas; lo escrito queda como borrador y se avisa arriba
    useEffect(() => {
      // filas y activo del mismo dibujo (el ref puede ir ya un paso adelante)
      if (activo && activoRef.current === activo && !filas.some(f => f.id === activo.id)) {
        activoRef.current = null; setActivo(null); setLista(null);
      }
    });

    // Cambiar de pantalla también es salir del renglón
    const alCerrar = useRef(null);
    alCerrar.current = () => {
      const a = activoRef.current;
      if (!a) return;
      activoRef.current = null;
      normalizar(a.id, a.col);
      confirmar(a.id, false, { preguntar: false });
    };
    useEffect(() => () => alCerrar.current(), []);
    useEffect(() => { montada.current = true; return () => { montada.current = false; }; }, []);

    // Borradores que ya quedaron guardados (o que ya no cambian nada)
    useEffect(() => {
      const sobran = {};
      // Borrado pedido aquí y ya aplicado (pasó el PIN): su corrección pendiente se va con él
      for (const id of borradas.current) if (!movsPorId.has(id) && borradoresRef.current[id]) sobran[id] = null;
      // Con la lista vacía (aún sin cargar) no se puede saber qué sobra de lo demás
      for (const b of movs.length ? Object.values(borradoresRef.current) : []) {
        if (b.guardando || (activoRef.current && activoRef.current.id === b.id)) continue;
        if (b.nuevo) { if (b.movId && movsPorId.has(b.movId)) sobran[b.id] = null; }
        else {
          const m = movsPorId.get(b.id);
          if (m && !H.huboCambios({ ...H.movARenglon(m), ...b.cambios }, m)) sobran[b.id] = null;
        }
      }
      if (Object.keys(sobran).length) escribirStore(sobran);
    }, [movs]);

    // Otra pestaña guardó o capturó algo
    useEffect(() => {
      const alCambiar = (e) => {
        if (e.key !== claveStore) return;
        const disco = leerStore(claveStore);
        const a = activoRef.current;
        if (a && borradoresRef.current[a.id] && !disco[a.id]) disco[a.id] = borradoresRef.current[a.id];
        borradoresRef.current = disco;
        setBorradores(disco);
      };
      window.addEventListener('storage', alCambiar);
      return () => window.removeEventListener('storage', alCambiar);
    }, [claveStore]);

    // La lista sigue a su celda cuando se desplaza la hoja o la página
    useEffect(() => {
      if (!lista) return;
      const seguir = () => {
        const el = hojaRef.current && hojaRef.current.querySelector('input[data-hj-activa]');
        setLista(prev => (prev && el ? { ...prev, estilo: posicion(el) } : null));
      };
      window.addEventListener('scroll', seguir, true);
      window.addEventListener('resize', seguir);
      return () => { window.removeEventListener('scroll', seguir, true); window.removeEventListener('resize', seguir); };
    }, [!!lista]);

    useLayoutEffect(() => {
      const el = listaRef.current && listaRef.current.querySelector('.hj-op-activa');
      if (el) el.scrollIntoView({ block: 'nearest' });
    }, [indice]);

    // Como al abrir el Excel: se llega hasta lo último, donde está el renglón en blanco
    const vista = cajaId + '|' + mes;
    const yaBajo = useRef('');
    useEffect(() => {
      const w = scrollRef.current;
      if (!w || activoRef.current || yaBajo.current === vista || !delMes.length) return;
      yaBajo.current = vista;
      w.scrollTop = w.scrollHeight;
    }, [vista, delMes.length]);

    useEffect(() => {
      if (!aviso) return;
      const t = setTimeout(() => setAviso(null), aviso.corto ? 3000 : 15000);
      return () => clearTimeout(t);
    }, [aviso]);

    // ---------- Dibujo ----------
    // Los botones dentro de la hoja no le quitan el foco a la celda
    const quieto = (e) => e.preventDefault();

    const celda = (f, col, r, perm, errores, n) => {
      const enFila = !!activo && activo.id === f.id;
      const esActiva = enFila && activo.col === col;
      const calculada = col === 'mes' || col === 'semana';
      const conCampo = enFila && perm.editable && !calculada;
      let texto = r[col];
      if (calculada) {
        const iso = H.leerFecha(r.fecha, (f.b && f.b.ref) || mes);
        const s = iso && H.mesSemana(iso);
        texto = s ? (col === 'mes' ? s.mes : 'SEMANA ' + s.semana) : '';
      }
      const clases = [
        calculada && 'hj-calc', esMonto(col) && 'hj-monto', esMonto(col) && 'hj-' + col,
        conCampo && 'hj-con-campo', esActiva && !conCampo && 'hj-seleccion',
        errores && errores[col] && 'hj-celda-error',
        col === 'tipo' && f.mov && !texto && !enFila && 'hj-celda-falta',
      ].filter(Boolean).join(' ');

      return (
        <td
          key={col}
          className={clases}
          title={errores && errores[col] ? errores[col] : (!conCampo && !calculada && texto ? texto : undefined)}
          tabIndex={esActiva && !conCampo ? -1 : undefined}
          data-hj-activa={esActiva && !conCampo ? '' : undefined}
          onFocus={conCampo ? undefined : () => { conFoco.current = true; }}
          onMouseDown={e => { if (e.target.tagName !== 'INPUT') e.preventDefault(); }}
          onClick={() => {
            const destino = perm.editable && calculada ? 'fecha' : col;
            colInicio.current = destino;
            irA({ id: f.id, col: destino });
          }}
        >
          {conCampo ? (
            <div className="hj-campo">
              <input
                value={r[col]}
                data-hj-activa={esActiva ? '' : undefined}
                aria-label={`${TITULOS[col]}, renglón ${n}`}
                placeholder={col === 'fecha' ? 'dd/mm' : (f.blanca && col === 'concepto' ? 'Escribe o pega aquí' : '')}
                inputMode={esMonto(col) ? 'decimal' : 'text'}
                enterKeyHint="next"
                autoComplete="off"
                autoCorrect="off"
                spellCheck={false}
                onFocus={() => {
                  conFoco.current = true;
                  const a = activoRef.current;
                  if (!a || a.id !== f.id || a.col !== col) irA({ id: f.id, col });
                }}
                onChange={e => {
                  escribir(f, { [col]: e.target.value });
                  if (CON_LISTA.includes(col)) { if (e.target.value.trim()) abrirLista(e.target, false); else setLista(null); }
                }}
              />
              {esActiva && CON_LISTA.includes(col) && (
                <button type="button" className="hj-flecha" tabIndex={-1} aria-label={`Ver opciones de ${TITULOS[col]}`}
                  onMouseDown={quieto}
                  onClick={e => {
                    e.stopPropagation();
                    if (lista) setLista(null); else abrirLista(e.currentTarget.previousSibling, true);
                  }}>▾</button>
              )}
            </div>
          ) : (f.blanca && col === 'concepto' ? <span className="hj-pista">Escribe o pega aquí</span> : texto)}
        </td>
      );
    };

    const renglones = [];
    filas.forEach((f, i) => {
      const n = i + 1;
      const r = renglonDe(f);
      const perm = permisoDe(f);
      const enFila = !!activo && activo.id === f.id;
      const b = f.b;
      const huerfano = !!b && !b.nuevo && !f.mov;
      const pendiente = !!b && (b.nuevo || huerfano);
      const mostrar = !!b && !b.guardando && (b.revisado || !enFila) && !(b.nuevo && H.estaVacio(r));
      const v = mostrar && !huerfano ? H.validarRenglon(r, { cats, ref: b.ref, original: f.mov || undefined }) : null;
      const rep = b && b.nuevo ? revision.get(b.id)?.rep : null;
      const faltaTipo = !f.blanca && (f.mov && !b ? !H.movARenglon(f.mov).tipo : !!v && v.faltaTipo);
      const clases = [
        enFila && 'hj-fila-activa', pendiente && 'hj-pendiente', !pendiente && b && 'hj-cambiada',
        !perm.editable && !f.blanca && 'hj-solo', deHoy.has(f.id) && 'hj-hoy', f.blanca && 'hj-blanca',
      ].filter(Boolean).join(' ');

      renglones.push(
        <tr key={f.id} className={clases}>
          <th scope="row" className="hj-num"
            title={[f.mov && f.mov.usuario && `Capturó ${f.mov.usuario}`, !perm.editable && perm.motivo].filter(Boolean).join(' · ') || undefined}
            onMouseDown={quieto}
            onClick={() => { colInicio.current = 'fecha'; irA({ id: f.id, col: 'fecha' }); }}
          >
            {n}
            {f.mov && !perm.editable && perm.marca && perm.marca !== 'SOLO LECTURA' && <span className="hj-candado">🔒</span>}
          </th>
          {H.COLUMNAS.map(col => celda(f, col, r, perm, v && v.errores, n))}
          {/* La celda recorta lo que no cabe: primero los botones y al final lo que ya se ve de otra
              forma (el repetido tiene su mensaje debajo y "sin guardar" ya lo dice el color) */}
          <td className="hj-marcas">
            {b && b.nuevo && !b.guardando && !H.estaVacio(r) && (
              <button type="button" className="hj-icono" title="Quitar este renglón (no se ha guardado)" aria-label={`Quitar renglón ${n}`}
                onMouseDown={quieto} onClick={() => quitar([b.id])}>✕</button>
            )}
            {f.mov && perm.editable && puedeBorrar && onDelete && (
              <button type="button" className="hj-icono hj-borrar" tabIndex={-1} title="Eliminar (requiere PIN)" aria-label={`Eliminar renglón ${n}`}
                onMouseDown={quieto} onClick={() => { irA(null); borradas.current.add(f.id); onDelete(f.id); }}>🗑</button>
            )}
            {b && b.guardando && <span className="hj-chip">guardando…</span>}
            {faltaTipo && <span className="hj-chip hj-chip-falta">falta tipo</span>}
            {rep && <span className="hj-chip hj-chip-rep">posible repetido</span>}
            {b && !b.guardando && !H.estaVacio(r) && <span className="hj-chip hj-chip-pend">sin guardar</span>}
            {f.mov && !perm.editable && perm.marca && perm.marca !== 'SOLO LECTURA' && (
              <span className="hj-chip" title={perm.motivo}>🔒 {perm.marca === 'DE OTRA PERSONA' ? 'de otra persona' : perm.marca}</span>
            )}
          </td>
        </tr>
      );

      if (!mostrar) return;
      // Lo pegado que está bien no necesita mensaje: se guarda con el botón de arriba
      if (b.nuevo && b.origen === 'pegado' && v.ok && !rep && !b.error && perm.editable) return;
      const mensajes = [];
      if (huerfano) mensajes.push('Este movimiento se borró. Lo que escribiste sigue aquí.');
      // Sin permiso no hay botón de guardar: decir por qué
      if (!perm.editable && perm.motivo && perm.motivo !== b.error) mensajes.push(perm.motivo);
      if (v) mensajes.push(...Object.values(v.errores));
      if (rep) mensajes.push(rep.origen === 'sistema'
        ? 'Posible repetido: ya hay uno guardado con la misma fecha, cantidad y concepto en esta caja.'
        : 'Posible repetido: está dos veces en lo que falta por guardar.');
      if (b.sinSaldo && perm.editable) mensajes.push('Deja la caja en negativo: pulsa «Guardar» para confirmarlo.');
      if (b.error) mensajes.push(b.error);
      if (!mensajes.length) mensajes.push('Falta guardar este renglón.');
      renglones.push(
        <tr key={f.id + ':aviso'} className={'hj-mensaje' + (v && !v.ok ? ' hj-mensaje-error' : '')}>
          <th className="hj-num" aria-hidden="true">!</th>
          <td colSpan={H.COLUMNAS.length + 1}>
            <div className="hj-mensaje-caja">
              <span>{mensajes.join(' · ')}</span>
              {huerfano ? (
                <React.Fragment>
                  {puedeCapturar && <button type="button" className="btn-primary tiny" onMouseDown={quieto} onClick={() => comoNuevo(b)}>Guardar como nuevo</button>}
                  <button type="button" className="btn-ghost tiny" onMouseDown={quieto} onClick={() => quitar([b.id])}>Quitar</button>
                </React.Fragment>
              ) : (
                <React.Fragment>
                  {v && v.ok && perm.editable && (
                    <button type="button" className="btn-primary tiny" onMouseDown={quieto}
                      onClick={() => { if (enFila) irA(null, false); confirmar(b.id, true); }}>{rep ? 'Guardar igual' : 'Guardar'}</button>
                  )}
                  {b.nuevo
                    ? <button type="button" className="btn-ghost tiny" onMouseDown={quieto} onClick={() => quitar([b.id])}>Quitar</button>
                    : <button type="button" className="btn-ghost tiny" onMouseDown={quieto} onClick={() => deshacerRenglon(b.id)}>Deshacer cambios</button>}
                </React.Fragment>
              )}
            </div>
          </td>
        </tr>
      );
    });

    // Barra de fórmula: la celda activa completa
    const posActiva = filaActiva ? filas.indexOf(filaActiva) : -1;
    const colActiva = filaActiva ? H.COLUMNAS.indexOf(activo.col) : -1;
    const fxEditable = !!filaActiva && permisoActivo.editable && H.CAMPOS.includes(activo.col);
    let fxTexto = '';
    if (filaActiva) {
      if (H.CAMPOS.includes(activo.col)) fxTexto = renglonActivo[activo.col];
      else {
        const s = H.mesSemana(H.leerFecha(renglonActivo.fecha, mes));
        fxTexto = s ? (activo.col === 'mes' ? s.mes : 'SEMANA ' + s.semana) : '';
      }
    }
    const motivoActivo = filaActiva && !permisoActivo.editable ? permisoActivo.motivo : '';
    const s = H.mesSemana(hoy);

    return (
      <div className="view hj-view">
        <header className="view-head">
          <div>
            <div className="eyebrow">TU HOJA DE SIEMPRE</div>
            <h1 className="view-title">HOJA DE CAJA</h1>
          </div>
          {puedeCapturar && (
            <div className="hj-aporte" role="status">
              <strong>Tu trabajo de hoy</strong>
              <span><b className="mono">{aporte.capturados}</b> {aporte.capturados === 1 ? 'renglón capturado' : 'renglones capturados'}</span>
              <span className={aporte.faltanTipo ? 'hj-aporte-falta' : ''}>
                <b className="mono">{aporte.faltanTipo}</b> por completar (sin TIPO)
              </span>
              {aporte.faltanTipo > 0 && <button type="button" className="btn-ghost tiny" onClick={completarTipo}>Completar</button>}
              {sinGuardar.length > 0 && <span className="hj-aporte-falta"><b className="mono">{sinGuardar.length}</b> sin guardar</span>}
            </div>
          )}
        </header>

        {!puedeCapturar && <div className="hj-nota">{permisoAlta.motivo} La hoja se ve completa, sin cambios.</div>}
        {sinDisco && <div className="hj-nota hj-nota-alerta" role="alert">Este equipo no dejó guardar el borrador. No cierres ni recargues la página hasta guardar tus renglones.</div>}
        {enOtroLado.length > 0 && (
          <div className="hj-nota hj-nota-alerta">
            {enOtroLado.length === 1 ? 'Hay 1 renglón sin guardar' : `Hay ${enOtroLado.length} renglones sin guardar`} en otro mes o caja.
            <button type="button" className="btn-ghost tiny" onClick={() => irAPendiente(enOtroLado[0])}>Ir a verlo</button>
          </div>
        )}
        {sinCaja.length > 0 && caja && puedeCapturar && (
          <div className="hj-nota hj-nota-alerta">
            {sinCaja.length === 1 ? 'Hay 1 renglón sin guardar' : `Hay ${sinCaja.length} renglones sin guardar`} de una caja que ya no puedes usar.
            <button type="button" className="btn-ghost tiny" onClick={() => escribirStore(Object.fromEntries(sinCaja.map(b => [b.id, b.nuevo
              ? { ...b, caja: cajaId, origen: 'pegado', inicial: b.cambios, revisado: true } // se guarda solo si la persona lo pide
              : { ...b, caja: cajaId }])))}>
              Traer a {caja.nombre}
            </button>
          </div>
        )}

        {!caja ? (
          <div className="empty pad">No hay cajas disponibles. Pide al administrador que cree una o te dé acceso.</div>
        ) : (
          <React.Fragment>
            <div className="hj-resumen">
              <div>
                <span>SALDO DE LA CAJA</span>
                <strong className={saldo < 0 ? 'hj-neg' : ''}>{fmtMXN(saldo)}</strong>
              </div>
              <div>
                <span>TOTAL EGRESOS · {nombreMes(H, mes)}</span>
                <strong className="hj-neg">{fmtMXN(totales.gasto)}</strong>
              </div>
              <div>
                <span>TOTAL INGRESOS · {nombreMes(H, mes)}</span>
                <strong className="hj-pos">{fmtMXN(totales.ingreso)}</strong>
              </div>
            </div>
            {(totales.traspasoEntra > 0 || totales.traspasoSale > 0) && (
              <div className="hj-traspasos">
                ⇄ Traspasos del mes (no cuentan como ingreso ni gasto): entran <b className="mono">{fmtMXN(totales.traspasoEntra)}</b> · salen <b className="mono">{fmtMXN(totales.traspasoSale)}</b>
              </div>
            )}

            <div className="hj-barra">
              <button type="button" className="btn-ghost tiny" aria-label="Mes anterior" onClick={() => elegirMes(moverMes(mes, -1))}>◀</button>
              <select className="text-input compact" aria-label="Mes" value={mes} onChange={e => elegirMes(e.target.value)}>
                {mesesOrdenados.map(k => <option key={k} value={k}>{nombreMes(H, k)}</option>)}
              </select>
              <button type="button" className="btn-ghost tiny" aria-label="Mes siguiente" onClick={() => elegirMes(moverMes(mes, 1))}>▶</button>
              {s && mes !== s.clave && <button type="button" className="btn-ghost tiny" onClick={() => elegirMes(s.clave)}>Este mes</button>}
              <span className="hj-rango" title="Fechas que abarca este mes: semanas completas, de lunes a domingo">{H.rangoMes(mes)?.texto}</span>
              <span className="hj-hueco" />
              {porGuardar.length > 0 && (
                <button type="button" className="btn-primary tiny" disabled={guardandoLote} onClick={() => guardarPendientes(porGuardar)}>
                  {guardandoLote ? 'Guardando…' : `Guardar ${porGuardar.length} ${porGuardar.length === 1 ? 'renglón' : 'renglones'}`}
                  {!guardandoLote && porGuardar.length > sinRepetir.length && ` (${porGuardar.length - sinRepetir.length} repetido${porGuardar.length - sinRepetir.length === 1 ? '' : 's'})`}
                </button>
              )}
              {sinRepetir.length > 0 && sinRepetir.length < porGuardar.length && (
                <button type="button" className="btn-ghost tiny" disabled={guardandoLote} onClick={() => guardarPendientes(sinRepetir)}>
                  Guardar sin los repetidos ({sinRepetir.length})
                </button>
              )}
              {conError.length > 0 && <span className="hj-chip hj-chip-rep">{conError.length} con errores</span>}
              {pegados.length > 1 && (
                <button type="button" className="btn-ghost tiny" disabled={guardandoLote}
                  onClick={() => { if (confirm(`¿Quitar los ${pegados.length} renglones pegados que no se han guardado?`)) quitar(pegados.map(b => b.id)); }}>
                  Quitar pegados
                </button>
              )}
              {puedeCapturar && (
                <button type="button" className="btn-ghost tiny" onMouseDown={quieto}
                  onClick={() => { colInicio.current = 'fecha'; irA({ id: blancaId, col: 'fecha' }); }}>
                  ＋ Renglón
                </button>
              )}
            </div>

            <div className="hj-libro">
              <div ref={hojaRef} onKeyDown={teclas} onPaste={pegar} onBlur={alPerderFoco}>
                <div className="hj-fx">
                  <div className="hj-ref mono">{posActiva >= 0 ? LETRAS[colActiva] + (posActiva + 1) : ''}</div>
                  <div className="hj-fx-signo" aria-hidden="true">fx</div>
                  <input
                    aria-label="Barra de fórmula"
                    value={fxTexto}
                    readOnly={!fxEditable}
                    disabled={!filaActiva}
                    autoComplete="off"
                    onFocus={() => { conFoco.current = true; setLista(null); }}
                    onChange={e => { if (fxEditable) escribir(filaActiva, { [activo.col]: e.target.value }); }}
                  />
                </div>

                <div className="hj-scroll" ref={scrollRef}>
                  <table className="hj-tabla">
                    <colgroup>
                      <col className="hj-col-num" />
                      {H.COLUMNAS.map(col => <col key={col} className={'hj-col-' + col} />)}
                      <col className="hj-col-marcas" />
                    </colgroup>
                    <thead>
                      <tr className="hj-letras">
                        <th className="hj-num" aria-hidden="true" />
                        {H.COLUMNAS.map((col, i) => <th key={col} data-col={col} className={colActiva === i ? 'hj-letra-activa' : ''} aria-hidden="true">{LETRAS[i]}</th>)}
                        <th aria-hidden="true" />
                      </tr>
                      <tr className="hj-titulos">
                        <th className="hj-num" aria-hidden="true" />
                        {H.COLUMNAS.map(col => <th key={col} data-col={col} scope="col">{TITULOS[col]}</th>)}
                        <th scope="col" aria-label="Estado" />
                      </tr>
                    </thead>
                    <tbody>{renglones}</tbody>
                  </table>
                  {!filas.length && <div className="empty pad">Sin movimientos en {nombreMes(H, mes)}.</div>}
                </div>

                {sugerencias.length > 0 && (
                  <div className="hj-lista" ref={listaRef} role="listbox" style={lista.estilo} onMouseDown={quieto}>
                    {sugerencias.map((o, i) => (
                      <div key={o.valor + (o.lado || '')} role="option" aria-selected={i === indice}
                        className={'hj-op' + (i === indice ? ' hj-op-activa' : '')}
                        onClick={() => elegirSugerencia(o)}>
                        <span>{o.valor}</span>
                        {o.lado && <small>{o.lado === 'INGRESO' ? 'ingreso' : 'gasto'}</small>}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="hj-estado">
                <span>{motivoActivo ? '🔒 ' + motivoActivo
                  : puedeCapturar ? 'Tab: a un lado · Enter: abajo · Esc: deshacer el renglón · Ctrl+V: pegar desde Excel' : 'Solo consulta'}</span>
                {aviso && (
                  <span className="hj-aviso" role="status">
                    {aviso.texto}
                    {aviso.fn && <button type="button" className="link-btn" onClick={() => { const hacer = aviso.fn; setAviso(null); hacer(); }}>{aviso.accion}</button>}
                  </span>
                )}
              </div>

              <div className="hj-pestanas" role="tablist" aria-label="Cajas">
                {cajasUso.map(c => {
                  const faltan = sinGuardar.filter(x => cajaDe(x) === c.id).length;
                  return (
                    <button type="button" key={c.id} role="tab" aria-selected={c.id === cajaId}
                      className={'hj-pestana' + (c.id === cajaId ? ' hj-actual' : '')}
                      onClick={() => elegirCaja(c.id)}>
                      {c.icon || (c.tipo === 'BANCO' ? '🏦' : c.tipo === 'CREDITO' ? '💳' : '💵')} {c.nombre}
                      {faltan > 0 && <em title="Renglones sin guardar">{faltan}</em>}
                    </button>
                  );
                })}
              </div>
            </div>
          </React.Fragment>
        )}
      </div>
    );
  }

  function HojaCajaView(props) {
    if (!window.KBotHoja) return <div className="view"><div className="empty pad">No se pudo cargar la hoja. Recarga la página.</div></div>;
    // Cada persona empieza con sus propios borradores
    return <Hoja key={(props.user && props.user.id) || 'local'} {...props} />;
  }

  window.HojaCajaView = HojaCajaView;
})();
