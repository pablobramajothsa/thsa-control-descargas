// Cálculo del Control de Descargas.
//
// Reproduce la lógica del tablero QlikView "Control de Descargas" (LoadScript.txt): cruza por carta de porte
// (CP física "SSSS-NNNNNNNN") o CTG (CP electrónica, 11 dígitos) las fuentes
//   ALGORITMO  cartas de porte de venta, egresos e ingresos de planta (QVD del ERP)
//   WILLIAMS   descargas informadas por Williams Entregas
//   STOP       turnos descargados del sistema STOP
//   AFIP       CPE informadas por AFIP (WSCPE)
// y arma por cada CP/CTG los indicadores de estado (descargada, ferroviaria, presente en cada fuente,
// diferencias de kilos, CUIT y especie/cosecha, etc.).
//
// Las diferencias con el script original están marcadas con "DIF:".

import { stat } from 'node:fs/promises';
import { leerQvd } from './qvd.js';
import { leerHojaXlsx } from './xlsx.js';

export const CUIT_TOMAS_HNOS = '30537721274';
const CUIT_WILLIAMS = '30707386076';
const ESTADOS_WILLIAMS_OK = new Set([-1, 0, 2, 3, 4, 9]);

// ---------------------------------------------------------------- utilidades

const pad = (v, n) => String(Math.trunc(Number(v))).padStart(n, '0');
const fmtCP = (suc, num) => `${pad(suc, 4)}-${pad(num, 8)}`;
const idCTG = (ctg) => String(Math.round(Number(ctg)));
const vacio = (v) => v === null || v === undefined || v === '';
const cuitLimpio = (v) => (vacio(v) ? null : String(v).replace(/[^0-9]/g, '') || null);
const esElectronica = (v) => !(vacio(v) || v === 'No');

export function serialHoy() {
  const ahora = Date.now() - new Date().getTimezoneOffset() * 60000;
  return Math.floor(ahora / 86400000) + 25569;
}
export function serialAIso(s) {
  if (vacio(s) || !Number.isFinite(Number(s)) || Number(s) <= 0) return null;
  return new Date(Math.round((Number(s) - 25569) * 86400000)).toISOString().slice(0, 10);
}
export function serialAIsoHora(s) {
  if (vacio(s) || !Number.isFinite(Number(s)) || Number(s) <= 0) return null;
  return new Date(Math.round((Number(s) - 25569) * 86400000)).toISOString().slice(0, 16).replace('T', ' ');
}

/** ID de una carta de porte del ERP a partir de sucursal y número (igual que %ID en CARTAS_DE_PORTE). */
function idDesdeNumeroCP(suc, num) {
  if (vacio(num)) return null;
  const s = String(Math.trunc(Number(num)));
  if (s.length <= 9) return vacio(suc) ? null : fmtCP(suc, num);
  if (s[0] === '9') return vacio(suc) ? null : fmtCP(suc, s.slice(0, 8));
  return idCTG(num);
}

/** ID a partir de "CP" de STOP / "NumeroOrden" de Williams: primer dígito = sucursal, últimos 8 = número. */
function idDesdeCpCompacto(cp) {
  const s = String(Math.trunc(Number(cp)));
  return fmtCP(s[0], s.slice(-8));
}

function agrupar(filas, clave) {
  const m = new Map();
  for (const f of filas) {
    const k = clave(f);
    if (k === null) continue;
    let l = m.get(k);
    if (!l) m.set(k, (l = []));
    l.push(f);
  }
  return m;
}

const maxDe = (vals) => {
  let r = null;
  for (const v of vals) if (!vacio(v) && Number.isFinite(Number(v)) && (r === null || Number(v) > r)) r = Number(v);
  return r;
};
const suma = (vals) => vals.reduce((a, v) => a + (Number(v) || 0), 0);
function moda(vals) {
  const c = new Map();
  for (const v of vals) if (!vacio(v)) c.set(v, (c.get(v) || 0) + 1);
  let r = null, n = 0;
  for (const [v, k] of c) if (k > n) { r = v; n = k; }
  return r;
}

// ---------------------------------------------------------------- exclusiones ("Filtro de CP.xlsx")

const BASES_VALIDAS = new Set(['ALG', 'WILLIAMS', 'AFIP', 'AFIP_COMMENT', 'STOP', 'TODAS']);

/** Normaliza el CP escrito en la planilla al mismo formato de ID que usa el control. */
export function normalizarIdManual(texto) {
  const t = String(texto ?? '').trim();
  if (!t) return null;
  const partes = t.split('-').map((x) => x.trim()).filter(Boolean);
  if (partes.length >= 2 && partes.every((p) => /^\d+$/.test(p))) return fmtCP(partes[0], partes[1]);
  const dig = t.replace(/[^0-9]/g, '');
  if (dig.length >= 10) return idCTG(dig);
  return null;
}

async function leerExclusiones(ruta, avisos) {
  const res = { porBase: { ALG: new Set(), WILLIAMS: new Set(), AFIP: new Set(), STOP: new Set() }, comentarios: new Map(), total: 0, aplicables: 0, descartadas: [] };
  if (!ruta) return res;
  let filas;
  try {
    filas = await leerHojaXlsx(ruta, 'Filtro');
  } catch (e) {
    avisos.push(`No se pudo leer la planilla de exclusiones (${e.message}). Se calcula sin exclusiones.`);
    return res;
  }
  for (const f of filas.slice(1)) {
    const [cpTxt, baseTxt, obs] = f;
    if (!String(cpTxt ?? '').trim()) continue;
    res.total++;
    // DIF: QlikView compara la base tal cual (WildMatch sin comodines): "AFIP " o "ALGORITMO" no se aplican.
    // Acá se quitan espacios, se ignoran mayúsculas y "ALGORITMO" vale como "ALG".
    let base = String(baseTxt ?? '').trim().toUpperCase();
    if (base === 'ALGORITMO') base = 'ALG';
    const id = normalizarIdManual(cpTxt);
    if (!BASES_VALIDAS.has(base) || !id) {
      res.descartadas.push({ cp: String(cpTxt), base: String(baseTxt ?? ''), motivo: !BASES_VALIDAS.has(base) ? 'Base desconocida' : 'CP sin formato reconocible' });
      continue;
    }
    res.aplicables++;
    if (base === 'AFIP_COMMENT' || base === 'TODAS') res.comentarios.set(id, String(obs ?? '').trim());
    if (base === 'TODAS') for (const b of Object.keys(res.porBase)) res.porBase[b].add(id);
    else if (res.porBase[base]) res.porBase[base].add(id);
  }
  return res;
}

// ---------------------------------------------------------------- lectura de fuentes

async function infoArchivo(ruta) {
  try {
    const s = await stat(ruta);
    return { modificado: s.mtime.toISOString() };
  } catch {
    return { modificado: null };
  }
}

// Caché de lecturas: si el QVD no cambió (misma fecha y tamaño) y se pide lo mismo, no se vuelve a leer.
const cache = new Map();

async function cargar(nombre, ruta, opciones, fuentes, avisos, claveFiltro = '') {
  const t0 = Date.now();
  try {
    const s = await stat(ruta);
    const clave = `${ruta}|${(opciones.campos ?? []).join(',')}|${claveFiltro}`;
    const previo = cache.get(clave);
    let r;
    if (previo && previo.mtimeMs === s.mtimeMs && previo.size === s.size) {
      r = previo.r;
    } else {
      r = await leerQvd(ruta, opciones);
      cache.set(clave, { mtimeMs: s.mtimeMs, size: s.size, r });
    }
    fuentes[nombre] = {
      archivo: ruta, creado: r.encabezado.creado ? r.encabezado.creado.replace(' ', 'T') + 'Z' : null,
      filasArchivo: r.encabezado.filas, filasUsadas: r.filas.length, ms: Date.now() - t0,
    };
    if (r.faltantes.length) avisos.push(`${nombre}: el QVD no trae los campos ${r.faltantes.join(', ')}.`);
    return r.filas;
  } catch (e) {
    fuentes[nombre] = { archivo: ruta, error: e.message, ...(await infoArchivo(ruta)) };
    avisos.push(`${nombre}: no se pudo leer (${e.message}).`);
    return [];
  }
}

// ---------------------------------------------------------------- cálculo principal

/**
 * @param {object} cfg rutas y parámetros (ver config.js)
 * @returns {{generado, parametros, fuentes, avisos, exclusiones, registros, detalle}}
 */
export async function calcularControl(cfg) {
  const t0 = Date.now();
  const hoy = serialHoy();
  const desde = hoy - cfg.diasAtras;               // vDateFrom
  const fechaCorte = desde + cfg.diasGracia;      // vDateF: CPs enviadas antes se dan por cerradas
  const B = cfg.rutaBase, M = cfg.rutaMySql;
  const fuentes = {}, avisos = [];

  const exclusiones = await leerExclusiones(cfg.rutaExclusiones, avisos);

  // Las lecturas son independientes: se hacen en paralelo.
  const [entidades, plantas, procDest, cartasRaw, egresosRaw, ingresosRaw, stopAct, stopHist, williamsRaw, cpeRaw, especies] = await Promise.all([
    cargar('Entidades', B + 'ENTIDADES.QVD', {
      campos: ['ENT_TIPO_ENTIDAD', 'ENT_CODIGO', 'ENT_NOMBRE', 'ENT_CUIT', 'ENT_INACTIVA'],
      filtro: (f) => f.ENT_TIPO_ENTIDAD === 3 && f.ENT_INACTIVA === 'No',
    }, fuentes, avisos, desde),
    cargar('Plantas', B + 'PLANTAS.QVD', { campos: ['PLA_PLANTA', 'PLA_DESCRIPCION'] }, fuentes, avisos, desde),
    cargar('Procedencias/destinos', B + 'PROCEDENCIAS_DESTINOS.QVD', { campos: ['PDE_CODIGO', 'PDE_DESCRIPCION'] }, fuentes, avisos, desde),
    cargar('Cartas de porte (ALG)', B + 'CARTAS_DE_PORTE.QVD', {
      campos: ['CPE_TIPO_MOVIMIENTO', 'CPE_SUCURSAL_CARTA_PORTE', 'CPE_NUMERO_CARTA_PORTE', 'CPE_RENGLON', 'CPE_PLANTA', 'CPE_PROCEDENCIA',
        'CPE_DESTINO', 'CPE_ESPECIE', 'CPE_COSECHA', 'CPE_FECHA_ENVIO', 'CPE_FECHA_DESCARGA', 'CPE_KILOS_ENVIADOS', 'CPE_KILOS_DESCARGADOS',
        'CPE_KILOS_NETOS', 'CPE_RECHAZADA', 'CPE_COMPRADOR', 'CPE_VENDEDOR', 'CPE_CORREDOR', 'CPE_PATENTE_CAMION', 'CPE_TIPO_CONTRATO_VENTA',
        'CPE_CONTRATO_VENTA', 'CPE_ELECTRONICA'],
      filtro: (f) => (f.CPE_FECHA_ENVIO ?? 0) >= desde && f.CPE_TIPO_MOVIMIENTO === 'V' && (f.CPE_RECHAZADA ?? 'No') !== 'Sí',
    }, fuentes, avisos, desde),
    cargar('Egresos de planta (ALG)', B + 'EGRESOS_PLANTAS.QVD', {
      campos: ['EPL_PUNTO_EGRESO', 'EPL_NUMERO_EGRESO', 'EPL_TIPO_EGRESO', 'EPL_ESPECIE', 'EPL_COSECHA', 'EPL_FECHA_HORA_TARA', 'EPL_PLANTA',
        'EPL_TIPO_CONTRATO', 'EPL_CONTRATO', 'EPL_SUCURSAL_COMP_SALIDA', 'EPL_NUMERO_COMP_SALIDA', 'EPL_CTG', 'EPL_CPE_ELECTRONICA',
        'EPL_NUMERO_TICKET', 'EPL_NUMERO_VAGON', 'EPL_SUCURSAL_COMP_EXTERNO', 'EPL_NUMERO_COMP_EXTERNO', 'EPL_CUIT_PRODUCTOR',
        'EPL_NOMBRE_PRODUCTOR', 'EPL_PESO_MERCADERIA', 'EPL_NUMERO_CUPO'],
      // DIF: QlikView lee todos los egresos históricos; acá solo los de la ventana más un margen,
      // que son los únicos que pueden cruzar con CPs del período.
      filtro: (f) => vacio(f.EPL_FECHA_HORA_TARA) || f.EPL_FECHA_HORA_TARA >= desde - cfg.margenEgresos,
    }, fuentes, avisos, desde),
    cargar('Ingresos de planta (ALG)', B + 'INGRESOS_PLANTAS.QVD', {
      campos: ['IPL_PUNTO_INGRESO', 'IPL_NUMERO_INGRESO', 'IPL_TIPO_INGRESO', 'IPL_ESPECIE', 'IPL_COSECHA', 'IPL_FECHA_HORA', 'IPL_PLANTA',
        'IPL_CODIGO_COMP_EXTERNO', 'IPL_SUCURSAL_COMP_EXTERNO', 'IPL_NUMERO_COMP_EXTERNO', 'IPL_CTG', 'IPL_CPE_ELECTRONICA', 'IPL_PESO_NETO',
        'IPL_PRODUCTOR', 'IPL_NOMBRE_PRODUCTOR'],
      filtro: (f) => (f.IPL_FECHA_HORA ?? 0) >= desde && f.IPL_CODIGO_COMP_EXTERNO === 'CP',
    }, fuentes, avisos, desde),
    cargar('STOP (turnos)', M + 'STOP.QVD', { campos: CAMPOS_STOP, filtro: filtroStop(desde) }, fuentes, avisos, desde),
    cargar('STOP (historial)', M + 'STOP_HISTORY.QVD', { campos: CAMPOS_STOP, filtro: filtroStop(desde) }, fuentes, avisos, desde),
    cargar('Williams', M + 'WILLIAMSDISCHARGE_V9.QVD', {
      campos: ['id', 'CTG', 'PuntoVentaCartaPorte', 'NumeroOrden', 'Vagon', 'CargaFecha', 'DescargaFecha', 'NetoFinalKG', 'IdPosicionEstado',
        'PosicionEstadoDesc', 'ProductoDesc', 'Cosecha', 'Cupo', 'TitularDesc', 'DestinatarioDesc', 'DestinoLocalidad', 'Patente',
        'Observaciones', 'EstadoAfip'],
      filtro: (f) => (f.DescargaFecha ?? 0) >= desde,
    }, fuentes, avisos, desde),
    cargar('AFIP (WSCPE)', M + 'CPE.QVD', {
      campos: ['ctg', 'tipoCartaPorte', 'fechaEmision', 'estado', 'fechaInicioEstado', 'origenCuit', 'destinoCuit', 'destinatarioCuit',
        'cuitRepresentanteEntregador', 'codGrano', 'cosecha', 'pesoBruto', 'pesoTara', 'pesoBrutoDescarga', 'pesoTaraDescarga', 'created',
        'nroVagon', 'observaciones'],
      filtro: (f) => (f.fechaEmision ?? 0) >= desde && (f.created ?? 0) >= desde,
    }, fuentes, avisos, desde),
    cargar('Especies (STOP)', M + 'SPECIES.QVD', { campos: ['id', 'short', 'name'] }, fuentes, avisos, desde),
  ]);

  // ---- maestros
  const entPorCodigo = new Map(), nombrePorCuit = new Map();
  for (const e of entidades) {
    const cuit = cuitLimpio(e.ENT_CUIT);
    entPorCodigo.set(e.ENT_CODIGO, { nombre: e.ENT_NOMBRE, cuit });
    // ENTIDADES_CUITGROUP: por CUIT, el menor código
    if (cuit && cuit !== '0') {
      const prev = nombrePorCuit.get(cuit);
      if (!prev || e.ENT_CODIGO < prev.codigo) nombrePorCuit.set(cuit, { codigo: e.ENT_CODIGO, nombre: e.ENT_NOMBRE });
    }
  }
  const nombreEnt = (cod) => (vacio(cod) ? null : entPorCodigo.get(cod)?.nombre ?? null);
  const nombreCuit = (cuit) => nombrePorCuit.get(cuitLimpio(cuit))?.nombre ?? null;
  const plantaPorCod = new Map(plantas.map((p) => [p.PLA_PLANTA, p.PLA_DESCRIPCION]));
  const pdePorCod = new Map(procDest.map((p) => [p.PDE_CODIGO, p.PDE_DESCRIPCION]));
  const especiePorCod = new Map(especies.map((e) => [e.id, e.short]));

  // ---- ALGORITMO: cartas de porte
  const cartas = agrupar(cartasRaw, (f) => idDesdeNumeroCP(f.CPE_SUCURSAL_CARTA_PORTE, f.CPE_NUMERO_CARTA_PORTE));
  for (const id of exclusiones.porBase.ALG) cartas.delete(id);

  // ---- egresos
  const idEgreso = (f) => (esElectronica(f.EPL_CPE_ELECTRONICA)
    ? (vacio(f.EPL_CTG) ? null : idCTG(f.EPL_CTG))
    : (vacio(f.EPL_SUCURSAL_COMP_SALIDA) || vacio(f.EPL_NUMERO_COMP_SALIDA) ? null : fmtCP(f.EPL_SUCURSAL_COMP_SALIDA, f.EPL_NUMERO_COMP_SALIDA)));
  const egresosTodos = agrupar(egresosRaw, idEgreso);
  // EGRESOS_PLANTAS: egresos con ticket de CPs que están en CARTAS_DE_PORTE
  const egresos = new Map();
  for (const [id, l] of egresosTodos) {
    if (!cartas.has(id)) continue;
    const conTicket = l.filter((f) => !vacio(f.EPL_NUMERO_TICKET));
    if (conTicket.length) egresos.set(id, conTicket);
  }
  // BALANZA_VIRTUAL: egresos sin ticket con comprobante externo
  const balanzaVirtual = agrupar(
    egresosRaw.filter((f) => vacio(f.EPL_NUMERO_TICKET) && !vacio(f.EPL_NUMERO_COMP_EXTERNO) && (f.EPL_FECHA_HORA_TARA ?? 0) >= desde),
    idEgreso,
  );

  // ---- ingresos
  const idIngreso = (f) => (esElectronica(f.IPL_CPE_ELECTRONICA)
    ? (vacio(f.IPL_CTG) ? null : idCTG(f.IPL_CTG))
    : (vacio(f.IPL_SUCURSAL_COMP_EXTERNO) || vacio(f.IPL_NUMERO_COMP_EXTERNO) ? null : fmtCP(f.IPL_SUCURSAL_COMP_EXTERNO, f.IPL_NUMERO_COMP_EXTERNO)));
  const ingresos = agrupar(ingresosRaw.filter((f) => f.IPL_TIPO_INGRESO === 'E' || f.IPL_TIPO_INGRESO === 'C'), idIngreso);
  const acondicionadoras = agrupar(
    ingresosRaw.filter((f) => f.IPL_TIPO_INGRESO === 'R' || (f.IPL_PLANTA >= 1000 && f.IPL_PLANTA < 9000)),
    idIngreso,
  );

  // ---- STOP: último registro (mayor "modified") de cada turno descargado
  const stopPorTurno = new Map();
  for (const f of [...stopAct, ...stopHist]) {
    const prev = stopPorTurno.get(f.id);
    if (!prev || (f.modified ?? 0) > (prev.modified ?? 0)) stopPorTurno.set(f.id, f);
  }
  const stop = agrupar(
    [...stopPorTurno.values()].filter((f) => String(f.destinationCuit) !== CUIT_TOMAS_HNOS && String(f.addreseeCuit) !== CUIT_TOMAS_HNOS),
    (f) => {
      if (f.ctg <= 99999999) return idDesdeCpCompacto(f.cp);
      if (f.ctg < 1e10) return null; // CTG truncado (período en que la base de STOP usaba INT)
      return idCTG(f.ctg);
    },
  );
  for (const id of exclusiones.porBase.STOP) stop.delete(id);

  // ---- WILLIAMS: por CTG queda el registro de mayor id; sin CTG quedan todos
  const wilPorCtg = new Map(), wilSinCtg = [];
  for (const f of williamsRaw) {
    if (!f.CTG) { wilSinCtg.push(f); continue; }
    const prev = wilPorCtg.get(f.CTG);
    if (!prev || f.id > prev.id) wilPorCtg.set(f.CTG, f);
  }
  const williams = agrupar([...wilPorCtg.values(), ...wilSinCtg], (f) => {
    if (!f.CTG) return f.NumeroOrden > 100000 ? idDesdeCpCompacto(f.NumeroOrden) : null;
    if (f.CTG < 99999999) return idDesdeCpCompacto(f.NumeroOrden);
    return idCTG(f.CTG);
  });
  for (const id of exclusiones.porBase.WILLIAMS) williams.delete(id);

  // ---- AFIP (CPE)
  const tipoEgresoPorId = new Map();
  for (const [id, l] of egresosTodos) tipoEgresoPorId.set(id, l[l.length - 1].EPL_TIPO_EGRESO);
  const tipoIngresoPorId = new Map();
  for (const f of ingresosRaw) { const id = idIngreso(f); if (id) tipoIngresoPorId.set(id, f.IPL_TIPO_INGRESO); }
  const afip = agrupar(cpeRaw, (f) => (vacio(f.ctg) ? null : idCTG(f.ctg)));
  for (const id of exclusiones.porBase.AFIP) afip.delete(id);
  for (const [id, l] of afip) {
    for (const f of l) {
      f.vueltaAOrigen = !vacio(f.origenCuit) && String(f.origenCuit) === String(f.destinoCuit);
      f.williamsEntregas = String(f.cuitRepresentanteEntregador) === CUIT_WILLIAMS;
      f.especie = especiePorCod.get(f.codGrano) ?? null;
      f.tipoEgreso = tipoEgresoPorId.get(id) ?? 'N/A';
      f.tipoIngreso = tipoIngresoPorId.get(id) ?? 'N/A';
    }
  }

  // ---- STATUS por CP/CTG
  const ids = new Set([...cartas.keys(), ...williams.keys(), ...stop.keys(), ...afip.keys(), ...acondicionadoras.keys(), ...balanzaVirtual.keys(), ...ingresos.keys()]);
  const registros = [];
  for (const id of ids) {
    const cp = cartas.get(id) ?? [];
    const eg = egresos.get(id) ?? [];
    const ing = ingresos.get(id) ?? [];
    const wil = williams.get(id) ?? [];
    const st = stop.get(id) ?? [];
    const af = afip.get(id) ?? [];
    const acnd = acondicionadoras.get(id) ?? [];
    const bv = balanzaVirtual.get(id) ?? [];

    // Ferroviaria según ALG: algún egreso del ID con número de vagón
    const algFerro = eg.length > 0 && eg.every((e) => (e.EPL_NUMERO_VAGON ?? 0) > 0);
    const ingConNeto = ing.filter((i) => !vacio(i.IPL_PESO_NETO));
    const cpDescargada = (c) => !(vacio(c.CPE_FECHA_DESCARGA) && vacio(c.CPE_KILOS_DESCARGADOS));
    const wilOk = (w) => (w.NetoFinalKG ?? 0) !== 0 && ESTADOS_WILLIAMS_OK.has(w.IdPosicionEstado);

    // En QlikView cada fuente se une por ID y un indicador es "Si" cuando todas las combinaciones lo cumplen;
    // con una fila por fuente (el caso normal) equivale a: todas las filas de esa fuente lo cumplen.
    const algTodas = cp.length > 0 || (ing.length > 0 && ingConNeto.length === ing.length);
    const algAlguna = cp.length > 0 || ingConNeto.length > 0;
    const wilTodas = wil.length > 0 && wil.every(wilOk);
    const wilAlguna = wil.some(wilOk);
    const descTodas = (cp.length > 0 && cp.every(cpDescargada)) || (ing.length > 0 && ingConNeto.length === ing.length);

    const fechaEnvio =
      maxDe(cp.map((c) => c.CPE_FECHA_ENVIO)) ?? maxDe(af.map((a) => a.fechaEmision)) ?? maxDe(st.map((s) => s.ctgDateFrom))
      ?? maxDe(wil.map((w) => ((w.CargaFecha ?? 0) < 0 ? w.DescargaFecha : w.CargaFecha))) ?? maxDe(ing.map((i) => i.IPL_FECHA_HORA)) ?? 0;
    const fechaDescarga =
      maxDe(cp.map((c) => c.CPE_FECHA_DESCARGA)) ?? maxDe(af.map((a) => a.fechaInicioEstado)) ?? maxDe(st.map((s) => s.unloadedDate))
      ?? maxDe(wil.map((w) => w.DescargaFecha));
    // Sin el dato en todas las fuentes, las CPs enviadas antes de la fecha de corte se dan por cerradas.
    const conGracia = (ok) => (ok || fechaCorte >= fechaEnvio ? 'Si' : 'No');

    const kgWil = suma(wil.map((w) => w.NetoFinalKG));
    const kgAlg = cp.length ? suma(cp.map((c) => c.CPE_KILOS_NETOS)) : suma(ing.map((i) => i.IPL_PESO_NETO));

    const cuitCtg = af.length ? cuitLimpio(af[0].origenCuit) : null;
    const cuitIng = ing.map((i) => entPorCodigo.get(i.IPL_PRODUCTOR)?.cuit).find((x) => x) ?? null;
    const cuitEg = eg.map((e) => cuitLimpio(e.EPL_CUIT_PRODUCTOR)).find((x) => x) ?? null;
    const espcos = (esp, cos) => (vacio(esp) ? '' : String(esp).slice(0, 3)) + (vacio(cos) ? '' : String(cos));
    const espcosCtg = af.length ? espcos(af[0].especie, af[0].cosecha) : null;
    const espcosEg = eg.length ? espcos(eg[0].EPL_ESPECIE, eg[0].EPL_COSECHA) : null;
    const espcosIng = ing.length ? espcos(ing[0].IPL_ESPECIE, ing[0].IPL_COSECHA) : null;

    const c0 = cp[0], w0 = wil[0], s0 = st[0], a0 = af[0], i0 = ing[0];
    registros.push({
      id,
      tipo: /^\d+$/.test(id) ? 'CTG' : 'CP',
      fEnvio: serialAIso(fechaEnvio),
      fDescarga: serialAIso(fechaDescarga),
      fConfirmacion: serialAIso(maxDe(af.map((a) => a.fechaInicioEstado))),
      descargada: conGracia(descTodas),
      ferroviaria: (cp.length ? algFerro : wil.length > 0 && wil.every((w) => (w.Vagon ?? 0) !== 0)) ? 'Si' : 'No',
      algoritmo: conGracia(algTodas),
      williams: conGracia(wilTodas),
      stop: st.length ? 'Si' : 'No',
      afip: af.length && af.every((a) => a.estado === 'CN' && !a.vueltaAOrigen) ? 'Si' : 'No',
      // "Acond." en QlikView: ingresó a planta propia sin egreso de ALG y no es de acondicionadora.
      acondicionadora: !acnd.length && !eg.length && ing.length ? 'Si' : 'No',
      balanzaVirtual: bv.length ? 'Si' : 'No',
      vueltaAOrigen: af.length && af.every((a) => a.vueltaAOrigen) ? 'Si' : 'No',
      kgWilliams: kgWil,
      kgAlgoritmo: kgAlg,
      errorPeso: kgWil !== 0 && kgAlg !== 0 && kgWil !== kgAlg ? 'Si' : 'No',
      discrepanciaCuit: cuitCtg && ((cuitIng && cuitIng !== cuitCtg) || (cuitEg && cuitEg !== cuitCtg)) ? 'Si' : 'No',
      discrepanciaEspCos: espcosCtg !== null && ((espcosEg !== null && espcosEg !== espcosCtg) || (espcosIng !== null && espcosIng !== espcosCtg)) ? 'Si' : 'No',
      afipWilliams: af.some((a) => a.williamsEntregas) ? 'Si' : 'No',
      afipEstado: moda(af.map((a) => a.estado)),
      afipTipoEgreso: a0?.tipoEgreso ?? null,
      retiroProductor: af.some((a) => a.tipoEgreso === 'P') ? 'Si' : 'No',
      // La grilla principal de QlikView solo muestra CPs presentes en Algoritmo, Williams o STOP.
      mostrar: algAlguna || wilAlguna || st.length > 0,
      // Datos descriptivos (primera fuente que los tenga)
      especie: c0?.CPE_ESPECIE ?? i0?.IPL_ESPECIE ?? w0?.ProductoDesc ?? a0?.especie ?? null,
      cosecha: c0?.CPE_COSECHA ?? i0?.IPL_COSECHA ?? w0?.Cosecha ?? a0?.cosecha ?? null,
      planta: c0 ? plantaPorCod.get(c0.CPE_PLANTA) ?? c0.CPE_PLANTA : i0 ? plantaPorCod.get(i0.IPL_PLANTA) ?? i0.IPL_PLANTA : null,
      destino: c0 ? pdePorCod.get(c0.CPE_DESTINO) ?? null : w0?.DestinoLocalidad ?? null,
      comprador: c0 ? nombreEnt(c0.CPE_COMPRADOR) : w0?.DestinatarioDesc ?? (s0 ? nombreCuit(s0.addreseeCuit) : null),
      estadoWilliams: w0?.PosicionEstadoDesc ?? null,
      observacion: exclusiones.comentarios.get(id) ?? null,
      fuentes: { alg: cp.length, egr: eg.length, ing: ing.length, wil: wil.length, stop: st.length, afip: af.length, acond: acnd.length, bv: bv.length },
    });
  }
  registros.sort((a, b) => (b.fEnvio ?? '').localeCompare(a.fEnvio ?? '') || a.id.localeCompare(b.id));

  // Advertencia de fuentes desactualizadas (más de 2 días sin regenerarse)
  for (const [nombre, f] of Object.entries(fuentes)) {
    if (f.creado && Date.now() - Date.parse(f.creado) > 2 * 86400000) {
      avisos.push(`${nombre}: el archivo no se regenera desde ${f.creado.slice(0, 10)}; sus datos no cubren el período.`);
      f.desactualizada = true;
    }
  }

  // Detalle por fuente, para la ficha de cada CP/CTG
  const detalle = {
    cartas, egresos, ingresos, williams, stop, afip, acondicionadoras, balanzaVirtual,
    nombreEnt, nombreCuit, plantaPorCod, pdePorCod,
  };

  return {
    generado: new Date().toISOString(),
    duracionMs: Date.now() - t0,
    parametros: { desde: serialAIso(desde), fechaCorte: serialAIso(fechaCorte), diasAtras: cfg.diasAtras, diasGracia: cfg.diasGracia },
    fuentes,
    avisos,
    exclusiones: { total: exclusiones.total, aplicables: exclusiones.aplicables, descartadas: exclusiones.descartadas.length, ejemplosDescartadas: exclusiones.descartadas.slice(0, 20) },
    registros,
    detalle,
  };
}

const CAMPOS_STOP = ['id', 'status', 'ctg', 'cp', 'created', 'modified', 'destinationCuit', 'addreseeCuit', 'originCuit', 'ctgDateFrom',
  'unloadedDate', 'terminal', 'species', 'season', 'netWeight', 'domain', 'cancelled', 'rejected'];
const filtroStop = (desde) => (f) => f.status === 3 && !vacio(f.ctg) && f.ctg !== 0 && !vacio(f.cp) && f.cp !== 0 && (f.created ?? 0) >= desde;

// ---------------------------------------------------------------- ficha de una CP/CTG

const fecha = serialAIso, fechaHora = serialAIsoHora;

/** Devuelve las filas de cada fuente para un ID, con los campos que sirven para revisar el caso. */
export function fichaDe(res, id) {
  const d = res.detalle;
  const reg = res.registros.find((r) => r.id === id);
  if (!reg) return null;
  const g = (m) => m.get(id) ?? [];
  return {
    registro: reg,
    algoritmo: g(d.cartas).map((c) => ({
      'Sucursal / número': `${c.CPE_SUCURSAL_CARTA_PORTE} / ${c.CPE_NUMERO_CARTA_PORTE}`, Renglón: c.CPE_RENGLON,
      Planta: d.plantaPorCod.get(c.CPE_PLANTA) ?? c.CPE_PLANTA, Procedencia: d.pdePorCod.get(c.CPE_PROCEDENCIA) ?? c.CPE_PROCEDENCIA,
      Destino: d.pdePorCod.get(c.CPE_DESTINO) ?? c.CPE_DESTINO, Especie: c.CPE_ESPECIE, Cosecha: c.CPE_COSECHA,
      'Fecha envío': fecha(c.CPE_FECHA_ENVIO), 'Fecha descarga': fecha(c.CPE_FECHA_DESCARGA),
      'Kg enviados': c.CPE_KILOS_ENVIADOS, 'Kg descargados': c.CPE_KILOS_DESCARGADOS, 'Kg netos': c.CPE_KILOS_NETOS,
      Comprador: d.nombreEnt(c.CPE_COMPRADOR), Vendedor: d.nombreEnt(c.CPE_VENDEDOR), Corredor: d.nombreEnt(c.CPE_CORREDOR),
      Contrato: vacio(c.CPE_CONTRATO_VENTA) ? null : `${c.CPE_TIPO_CONTRATO_VENTA ?? ''} ${c.CPE_CONTRATO_VENTA}`.trim(), Patente: c.CPE_PATENTE_CAMION,
    })),
    egresos: g(d.egresos).map((e) => ({
      Egreso: `${pad(e.EPL_PUNTO_EGRESO, 4)}-${pad(e.EPL_NUMERO_EGRESO, 8)}`, Tipo: e.EPL_TIPO_EGRESO, Planta: d.plantaPorCod.get(e.EPL_PLANTA) ?? e.EPL_PLANTA,
      'Fecha tara': fechaHora(e.EPL_FECHA_HORA_TARA), Especie: e.EPL_ESPECIE, Cosecha: e.EPL_COSECHA, Ticket: e.EPL_NUMERO_TICKET,
      Vagón: e.EPL_NUMERO_VAGON, 'Kg mercadería': e.EPL_PESO_MERCADERIA, Productor: e.EPL_NOMBRE_PRODUCTOR, 'CUIT productor': e.EPL_CUIT_PRODUCTOR,
      Cupo: e.EPL_NUMERO_CUPO, Contrato: vacio(e.EPL_CONTRATO) ? null : `${e.EPL_TIPO_CONTRATO ?? ''} ${e.EPL_CONTRATO}`.trim(),
    })),
    ingresos: g(d.ingresos).map((i) => ({
      Ingreso: `${pad(i.IPL_PUNTO_INGRESO, 4)}-${pad(i.IPL_NUMERO_INGRESO, 8)}`, Tipo: i.IPL_TIPO_INGRESO, Planta: d.plantaPorCod.get(i.IPL_PLANTA) ?? i.IPL_PLANTA,
      'Fecha': fechaHora(i.IPL_FECHA_HORA), Especie: i.IPL_ESPECIE, Cosecha: i.IPL_COSECHA, 'Kg netos': i.IPL_PESO_NETO,
      Productor: i.IPL_NOMBRE_PRODUCTOR,
    })),
    williams: g(d.williams).map((w) => ({
      Orden: `${w.PuntoVentaCartaPorte ?? ''}-${w.NumeroOrden ?? ''}`, CTG: w.CTG, Estado: w.PosicionEstadoDesc, 'Código estado': w.IdPosicionEstado,
      Producto: w.ProductoDesc, Cosecha: w.Cosecha, 'Fecha carga': fecha(w.CargaFecha), 'Fecha descarga': fecha(w.DescargaFecha),
      'Kg neto final': w.NetoFinalKG, Vagón: w.Vagon, Cupo: w.Cupo, Titular: w.TitularDesc, Destinatario: w.DestinatarioDesc,
      Destino: w.DestinoLocalidad, Patente: w.Patente, 'Estado AFIP': w.EstadoAfip, Observaciones: w.Observaciones,
    })),
    stop: g(d.stop).map((s) => ({
      Turno: s.id, CTG: s.ctg, CP: s.cp, 'Fecha CTG': fecha(s.ctgDateFrom), 'Fecha descarga': fechaHora(s.unloadedDate),
      Origen: d.nombreCuit(s.originCuit) ?? s.originCuit, Destinatario: d.nombreCuit(s.addreseeCuit) ?? s.addreseeCuit,
      Destino: d.nombreCuit(s.destinationCuit) ?? s.destinationCuit, 'Kg netos': s.netWeight, Patente: s.domain,
    })),
    afip: g(d.afip).map((a) => ({
      CTG: a.ctg, Tipo: a.tipoCartaPorte, Estado: a.estado, 'Fecha emisión': fechaHora(a.fechaEmision), 'Fecha estado': fechaHora(a.fechaInicioEstado),
      Origen: d.nombreCuit(a.origenCuit) ?? a.origenCuit, Destino: d.nombreCuit(a.destinoCuit) ?? a.destinoCuit,
      Destinatario: d.nombreCuit(a.destinatarioCuit) ?? a.destinatarioCuit, Especie: a.especie, Cosecha: a.cosecha,
      'Kg bruto': a.pesoBruto, 'Kg tara': a.pesoTara, 'Kg bruto descarga': a.pesoBrutoDescarga, 'Kg tara descarga': a.pesoTaraDescarga,
      'Tipo egreso ALG': a.tipoEgreso, 'Vuelta a origen': a.vueltaAOrigen ? 'Sí' : 'No', Vagón: a.nroVagon, Observaciones: a.observaciones,
    })),
    acondicionadoras: g(d.acondicionadoras).map((i) => ({
      Ingreso: `${pad(i.IPL_PUNTO_INGRESO, 4)}-${pad(i.IPL_NUMERO_INGRESO, 8)}`, Tipo: i.IPL_TIPO_INGRESO,
      Planta: d.plantaPorCod.get(i.IPL_PLANTA) ?? i.IPL_PLANTA, Fecha: fechaHora(i.IPL_FECHA_HORA), 'Kg netos': i.IPL_PESO_NETO,
    })),
    balanzaVirtual: g(d.balanzaVirtual).map((e) => ({
      Egreso: `${pad(e.EPL_PUNTO_EGRESO, 4)}-${pad(e.EPL_NUMERO_EGRESO, 8)}`, Tipo: e.EPL_TIPO_EGRESO, Planta: d.plantaPorCod.get(e.EPL_PLANTA) ?? e.EPL_PLANTA,
      'Fecha tara': fechaHora(e.EPL_FECHA_HORA_TARA), 'Comprobante externo': `${e.EPL_SUCURSAL_COMP_EXTERNO ?? ''}-${e.EPL_NUMERO_COMP_EXTERNO ?? ''}`,
      'Kg mercadería': e.EPL_PESO_MERCADERIA,
    })),
  };
}
