// Lectura de las fuentes del control directo de las bases (reemplaza a los QVD de QlikView).
//
// Cada fuente pide los campos que usaba el tablero. Antes de consultar se miran las columnas que existen en la
// tabla: las que falten se informan como aviso y quedan vacías (como hacía el lector de QVD), en lugar de que
// falle toda la fuente. Los filtros por fecha se hacen en la base, así solo viaja la ventana del control.

import { consultarOracle, consultarMysql } from './bases.js';

const IDENT = /^[A-Za-z_][\w$#]*$/;
function ident(n, que) {
  if (!IDENT.test(n)) throw new Error(`${que} inválido: ${n}`);
  return n;
}

// ---------------------------------------------------------------- columnas existentes

const cacheColumnas = new Map(); // se renueva en cada cálculo (por si cambia la estructura)

async function columnasOracle(cfg, tabla) {
  const k = `ora|${cfg.oracle.esquema}.${tabla}`;
  if (!cacheColumnas.has(k)) {
    const filas = await consultarOracle(cfg,
      'SELECT COLUMN_NAME FROM ALL_TAB_COLUMNS WHERE OWNER = :esquema AND TABLE_NAME = :tabla',
      { esquema: cfg.oracle.esquema.toUpperCase(), tabla: tabla.toUpperCase() });
    cacheColumnas.set(k, new Map(filas.map((f) => [String(f.COLUMN_NAME).toUpperCase(), String(f.COLUMN_NAME)])));
  }
  return cacheColumnas.get(k);
}

async function columnasMysql(cfg, tabla) {
  const k = `my|${cfg.mysql.base}.${tabla}`;
  if (!cacheColumnas.has(k)) {
    const filas = await consultarMysql(cfg,
      'SELECT COLUMN_NAME AS c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [cfg.mysql.base, tabla]);
    cacheColumnas.set(k, new Map(filas.map((f) => [String(f.c).toUpperCase(), String(f.c)])));
  }
  return cacheColumnas.get(k);
}

/** Nombre real de una tabla de MySQL (la búsqueda ignora mayúsculas; en Linux MySQL las distingue). */
async function tablaMysql(cfg, nombres) {
  const filas = await consultarMysql(cfg, 'SELECT TABLE_NAME AS t FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?', [cfg.mysql.base]);
  const reales = new Map(filas.map((f) => [String(f.t).toLowerCase(), String(f.t)]));
  for (const n of nombres) if (reales.has(n.toLowerCase())) return reales.get(n.toLowerCase());
  return null;
}

function elegir(existentes, campos, origen) {
  if (!existentes.size) throw new Error(`no existe ${origen} o el usuario no tiene permiso para verla`);
  const usar = campos.filter((c) => existentes.has(c.toUpperCase()));
  const faltan = campos.filter((c) => !existentes.has(c.toUpperCase()));
  return { usar, faltan };
}

async function selectOracle(cfg, tabla, campos, where = '', binds = {}) {
  const esq = ident(cfg.oracle.esquema, 'Esquema');
  const origen = `${esq}.${ident(tabla, 'Tabla')}`;
  const { usar, faltan } = elegir(await columnasOracle(cfg, tabla), campos, origen);
  const sql = `SELECT ${usar.join(', ')} FROM ${origen}${where ? ` WHERE ${where}` : ''}`;
  const filas = await consultarOracle(cfg, sql, binds);
  return { filas, faltan, origen: `Oracle ALG · ${origen}` };
}

async function selectMysql(cfg, tabla, campos, where = '', params = []) {
  const origen = `${cfg.mysql.base}.${ident(tabla, 'Tabla')}`;
  const existentes = await columnasMysql(cfg, tabla);
  const { usar, faltan } = elegir(existentes, campos, origen);
  const cols = usar.map((c) => `\`${existentes.get(c.toUpperCase())}\` AS \`${c}\``).join(', ');
  const sql = `SELECT ${cols} FROM \`${cfg.mysql.base}\`.\`${tabla}\`${where ? ` WHERE ${where}` : ''}`;
  const filas = await consultarMysql(cfg, sql, params);
  return { filas, faltan, origen: `MySQL ${cfg.mysql.host} · ${origen}` };
}

// ---------------------------------------------------------------- fuentes

const CAMPOS = {
  entidades: ['ENT_TIPO_ENTIDAD', 'ENT_CODIGO', 'ENT_NOMBRE', 'ENT_CUIT', 'ENT_INACTIVA'],
  plantas: ['PLA_PLANTA', 'PLA_DESCRIPCION'],
  procDest: ['PDE_CODIGO', 'PDE_DESCRIPCION'],
  cartas: ['CPE_TIPO_MOVIMIENTO', 'CPE_SUCURSAL_CARTA_PORTE', 'CPE_NUMERO_CARTA_PORTE', 'CPE_RENGLON', 'CPE_PLANTA', 'CPE_PROCEDENCIA',
    'CPE_DESTINO', 'CPE_ESPECIE', 'CPE_COSECHA', 'CPE_FECHA_ENVIO', 'CPE_FECHA_DESCARGA', 'CPE_KILOS_ENVIADOS', 'CPE_KILOS_DESCARGADOS',
    'CPE_KILOS_NETOS', 'CPE_RECHAZADA', 'CPE_COMPRADOR', 'CPE_VENDEDOR', 'CPE_CORREDOR', 'CPE_PATENTE_CAMION', 'CPE_TIPO_CONTRATO_VENTA',
    'CPE_CONTRATO_VENTA', 'CPE_ELECTRONICA'],
  egresos: ['EPL_PUNTO_EGRESO', 'EPL_NUMERO_EGRESO', 'EPL_TIPO_EGRESO', 'EPL_ESPECIE', 'EPL_COSECHA', 'EPL_FECHA_HORA_TARA', 'EPL_PLANTA',
    'EPL_TIPO_CONTRATO', 'EPL_CONTRATO', 'EPL_SUCURSAL_COMP_SALIDA', 'EPL_NUMERO_COMP_SALIDA', 'EPL_CTG', 'EPL_CPE_ELECTRONICA',
    'EPL_NUMERO_TICKET', 'EPL_NUMERO_VAGON', 'EPL_SUCURSAL_COMP_EXTERNO', 'EPL_NUMERO_COMP_EXTERNO', 'EPL_PRODUCTOR', 'EPL_CUIT_PRODUCTOR',
    'EPL_NOMBRE_PRODUCTOR', 'EPL_PESO_MERCADERIA', 'EPL_NUMERO_CUPO'],
  ingresos: ['IPL_PUNTO_INGRESO', 'IPL_NUMERO_INGRESO', 'IPL_TIPO_INGRESO', 'IPL_ESPECIE', 'IPL_COSECHA', 'IPL_FECHA_HORA', 'IPL_PLANTA',
    'IPL_CODIGO_COMP_EXTERNO', 'IPL_SUCURSAL_COMP_EXTERNO', 'IPL_NUMERO_COMP_EXTERNO', 'IPL_CTG', 'IPL_CPE_ELECTRONICA', 'IPL_PESO_NETO',
    'IPL_PRODUCTOR', 'IPL_NOMBRE_PRODUCTOR'],
  stop: ['id', 'status', 'ctg', 'cp', 'created', 'modified', 'destinationCuit', 'addreseeCuit', 'originCuit', 'ctgDateFrom',
    'unloadedDate', 'terminal', 'species', 'season', 'netWeight', 'domain', 'cancelled', 'rejected'],
  williams: ['id', 'CTG', 'PuntoVentaCartaPorte', 'NumeroOrden', 'Vagon', 'CargaFecha', 'DescargaFecha', 'NetoFinalKG', 'IdPosicionEstado',
    'PosicionEstadoDesc', 'ProductoDesc', 'Cosecha', 'Cupo', 'TitularDesc', 'DestinatarioDesc', 'DestinoLocalidad', 'Patente',
    'Observaciones', 'EstadoAfip'],
  cpe: ['ctg', 'tipoCartaPorte', 'fechaEmision', 'estado', 'fechaInicioEstado', 'origenCuit', 'destinoCuit', 'destinatarioCuit',
    'cuitRepresentanteEntregador', 'codGrano', 'cosecha', 'pesoBruto', 'pesoTara', 'pesoBrutoDescarga', 'pesoTaraDescarga', 'created',
    'nroVagon', 'observaciones'],
  especies: ['id', 'short', 'name'],
};

const vacio = (v) => v === null || v === undefined || v === '';
const maxDe = (filas, campo) => { let r = null; for (const f of filas) { const v = f[campo]; if (typeof v === 'number' && (r === null || v > r)) r = v; } return r; };

/**
 * Lee todas las fuentes en paralelo. Una fuente que falla queda vacía, con el error en `fuentes` y en `avisos`.
 * @param {object} cfg config.js
 * @param {string} desdeIso inicio de la ventana (YYYY-MM-DD)
 * @param {string} desdeEgresosIso inicio de la ventana de egresos (YYYY-MM-DD)
 */
export async function leerFuentes(cfg, desdeIso, desdeEgresosIso, fuentes, avisos) {
  cacheColumnas.clear();
  const desde = { desde: desdeIso };
  const fechaOra = (campo) => `${campo} >= TO_DATE(:desde, 'YYYY-MM-DD')`;

  async function leer(nombre, campoFecha, fn) {
    const t0 = Date.now();
    try {
      const r = await fn();
      if (!r) { fuentes[nombre] = { origen: null, filasUsadas: 0, ms: Date.now() - t0, sinTabla: true }; return []; }
      fuentes[nombre] = { origen: r.origen, filasUsadas: r.filas.length, ms: Date.now() - t0, conFecha: !!campoFecha,
        ultimoDato: r.ultimoDato !== undefined ? r.ultimoDato : campoFecha ? maxDe(r.filas, campoFecha) : null };
      if (r.faltan.length) avisos.push({ texto: `${nombre}: la tabla no tiene las columnas ${r.faltan.join(', ')}.`, publico: `${nombre}: faltan datos en esta fuente.` });
      return r.filas;
    } catch (e) {
      fuentes[nombre] = { origen: null, error: e.message, ms: Date.now() - t0 };
      avisos.push({ texto: `${nombre}: no se pudo leer (${e.message}).`, publico: `${nombre}: no se pudo leer.` });
      return [];
    }
  }

  const T = cfg.tablas;
  const res = await Promise.all([
    leer('Entidades', null, () => selectOracle(cfg, 'ENTIDADES', CAMPOS.entidades,
      "TRIM(ENT_TIPO_ENTIDAD) = '3' AND UPPER(TRIM(ENT_INACTIVA)) = 'NO'")),
    leer('Plantas', null, () => selectOracle(cfg, 'PLANTAS', CAMPOS.plantas)),
    leer('Procedencias/destinos', null, () => selectOracle(cfg, 'PROCEDENCIAS_DESTINOS', CAMPOS.procDest)),
    leer('Cartas de porte (ALG)', 'CPE_FECHA_ENVIO', () => selectOracle(cfg, 'CARTAS_DE_PORTE', CAMPOS.cartas,
      `${fechaOra('CPE_FECHA_ENVIO')} AND CPE_TIPO_MOVIMIENTO = 'V' AND UPPER(SUBSTR(NVL(TRIM(CPE_RECHAZADA), 'N'), 1, 1)) <> 'S'`, desde)),
    // DIF: QlikView lee todos los egresos históricos; acá solo los de la ventana más un margen,
    // que son los únicos que pueden cruzar con CPs del período.
    leer('Egresos de planta (ALG)', 'EPL_FECHA_HORA_TARA', () => selectOracle(cfg, 'EGRESOS_PLANTAS', CAMPOS.egresos,
      fechaOra('EPL_FECHA_HORA_TARA'), { desde: desdeEgresosIso })),
    leer('Ingresos de planta (ALG)', 'IPL_FECHA_HORA', () => selectOracle(cfg, 'INGRESOS_PLANTAS', CAMPOS.ingresos,
      `${fechaOra('IPL_FECHA_HORA')} AND TRIM(IPL_CODIGO_COMP_EXTERNO) = 'CP'`, desde)),
    leer('STOP (turnos)', 'created', () => selectMysql(cfg, T.stop, CAMPOS.stop,
      'status = 3 AND ctg IS NOT NULL AND ctg <> 0 AND cp IS NOT NULL AND cp <> 0 AND created >= ?', [desdeIso])),
    leer('STOP (historial)', 'created', async () => {
      // El historial es opcional: si la base no lo tiene, la fuente queda vacía sin error.
      const t = await tablaMysql(cfg, T.stopHistorial);
      if (!t) return null;
      // Los turnos descargados pasan de "stop" al historial alrededor de una semana después de creados. Para saber si la
      // tabla se sigue cargando se mira su último movimiento en cualquier estado, no el último descargado.
      const [r, [ultimo]] = await Promise.all([
        selectMysql(cfg, t, CAMPOS.stop,
          'status = 3 AND ctg IS NOT NULL AND ctg <> 0 AND cp IS NOT NULL AND cp <> 0 AND created >= ?', [desdeIso]),
        consultarMysql(cfg, `SELECT MAX(created) AS ultimo FROM \`${t}\``),
      ]);
      return { ...r, ultimoDato: ultimo?.ultimo ?? null };
    }),
    leer('Williams', 'DescargaFecha', () => selectMysql(cfg, T.williams, CAMPOS.williams, 'DescargaFecha >= ?', [desdeIso])),
    leer('AFIP (WSCPE)', 'created', () => selectMysql(cfg, T.cpe, CAMPOS.cpe, 'fechaEmision >= ? AND created >= ?', [desdeIso, desdeIso])),
    leer('Especies (STOP)', null, () => selectMysql(cfg, T.especies, CAMPOS.especies)),
  ]);

  // Nombre y CUIT del productor de egresos e ingresos: si la tabla no los trae, salen de Entidades.
  const [entidades, , , , egresos, ingresos] = res;
  const ent = new Map(entidades.map((e) => [e.ENT_CODIGO, e]));
  for (const e of egresos) {
    const p = ent.get(e.EPL_PRODUCTOR);
    if (vacio(e.EPL_NOMBRE_PRODUCTOR) && p) e.EPL_NOMBRE_PRODUCTOR = p.ENT_NOMBRE;
    if (vacio(e.EPL_CUIT_PRODUCTOR) && p) e.EPL_CUIT_PRODUCTOR = p.ENT_CUIT;
  }
  for (const i of ingresos) {
    const p = ent.get(i.IPL_PRODUCTOR);
    if (vacio(i.IPL_NOMBRE_PRODUCTOR) && p) i.IPL_NOMBRE_PRODUCTOR = p.ENT_NOMBRE;
  }
  return res;
}
