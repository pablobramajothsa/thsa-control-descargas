// Conexiones de solo lectura a las bases de origen:
//   Oracle de Algoritmo (ALG): cartas de porte, egresos, ingresos y maestros (esquema SYSADMIN)
//   MySQL "logistica":         STOP, Williams (williamsDischarge_v9), CPE de AFIP y especies
//
// Las filas se devuelven con los mismos nombres de campo que usaba el tablero QlikView y con los valores
// normalizados como los dejaba QlikView: texto sin espacios a los costados, números como número y
// fechas como número de serie (días desde 30/12/1899, con la hora como fracción).

import oracledb from 'oracledb';
import mysql from 'mysql2/promise';

// ---------------------------------------------------------------- normalización (igual que QlikView)

const RE_FECHA = /^(\d{4})-(\d{2})-(\d{2})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?/;
const RE_NUMERO = /^-?\d+(\.\d+)?$/;

/** "2026-12-04 15:30:00" → 46360.645833… (sin zona horaria: es la hora local tal como está en la base). */
export function textoASerial(t) {
  const m = RE_FECHA.exec(t);
  if (!m) return null;
  const [, a, me, d, h = '0', mi = '0', s = '0'] = m;
  if (a === '0000') return null; // "0000-00-00" de MySQL
  const dias = Date.UTC(+a, +me - 1, +d) / 86400000 + 25569;
  return dias + (+h * 3600 + +mi * 60 + +s) / 86400;
}

function normalizar(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'number') return v;
  if (typeof v === 'bigint') return Number(v);
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (Buffer.isBuffer(v)) return v.length === 1 ? v[0] : v.toString('utf8').trim() || null; // BIT(1) de MySQL
  if (v instanceof Date) return textoASerial(`${v.getFullYear()}-${String(v.getMonth() + 1).padStart(2, '0')}-${String(v.getDate()).padStart(2, '0')} ${v.getHours()}:${v.getMinutes()}:${v.getSeconds()}`);
  const t = String(v).trim();
  if (t === '') return null;
  if (RE_FECHA.test(t) && t.length <= 26) return textoASerial(t);
  // Como QlikView: el texto que es un número se usa como número (códigos, CTG, CUIT, contratos).
  if (RE_NUMERO.test(t) && t.length <= 15) return Number(t);
  return t;
}

const normalizarFila = (f) => { for (const k of Object.keys(f)) f[k] = normalizar(f[k]); return f; };

// ---------------------------------------------------------------- cortes de conexión

const CORTES = /ECONNRESET|ETIMEDOUT|EPIPE|PROTOCOL_CONNECTION_LOST|ORA-(03113|03114|03135|12170|12537|12547)|DPI-1080|NJS-50[0-3]/;
export const esCorte = (e) => CORTES.test(`${e?.code ?? ''} ${e?.message ?? ''}`);

/** Un corte momentáneo de la red o de la base no puede dejar una fuente sin leer: se prueba una vez más. */
export async function conReintento(consulta, esperaMs = 3000) {
  try {
    return await consulta();
  } catch (e) {
    if (!esCorte(e)) throw e;
    console.warn(`Se cortó la conexión con la base (${e.message}): se reintenta.`);
    await new Promise((r) => setTimeout(r, esperaMs));
    return consulta();
  }
}

// ---------------------------------------------------------------- Oracle (Algoritmo)

let poolOracle = null;
let modoOracle = null;

/** host:puerto/servicio o host:puerto:SID → descriptor completo (no depende de tnsnames.ora ni sqlnet.ora). */
export function armarDsn(texto) {
  const t = String(texto || '').trim();
  let m = /^(?:\/\/)?([\w.-]+)(?::(\d+))?\/([\w.$#-]+)$/.exec(t);
  if (m) return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${m[1]})(PORT=${m[2] || 1521}))(CONNECT_DATA=(SERVICE_NAME=${m[3]})))`;
  m = /^([\w.-]+):(\d+):([\w$#]+)$/.exec(t);
  if (m) return `(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)(HOST=${m[1]})(PORT=${m[2]}))(CONNECT_DATA=(SID=${m[3]})))`;
  return t; // alias de tnsnames o descriptor
}

async function obtenerPoolOracle(cfg) {
  if (poolOracle) return poolOracle;
  const o = cfg.oracle;
  if (!o.usuario || !o.clave) throw new Error('Faltan ORACLE_USUARIO / ORACLE_CLAVE en server/.env.');
  if (!modoOracle) {
    // Oracle 11g no admite el modo "thin" del driver (pide 12.1 o superior): con ORACLE_CLIENTE se usa el modo
    // "thick" con el Oracle Instant Client de 64 bits de esa carpeta (el 19 es el último que conecta con 11.2).
    if (o.cliente) { oracledb.initOracleClient({ libDir: o.cliente }); modoOracle = 'thick'; } else modoOracle = 'thin';
    oracledb.fetchAsString = [oracledb.DATE];
    oracledb.fetchArraySize = 2000;
  }
  poolOracle = await oracledb.createPool({
    user: o.usuario, password: o.clave, connectString: armarDsn(o.dsn), poolMin: 0, poolMax: 4, poolIncrement: 1,
    // Las fechas se leen como texto ISO: sin conversiones de zona horaria entre el servidor y la base.
    sessionCallback: (cn, _tag, cb) => cn.execute("ALTER SESSION SET NLS_DATE_FORMAT = 'YYYY-MM-DD HH24:MI:SS'").then(() => cb(), cb),
  });
  return poolOracle;
}

export const consultarOracle = (cfg, sql, binds = {}) => conReintento(() => leerOracle(cfg, sql, binds));

async function leerOracle(cfg, sql, binds) {
  const pool = await obtenerPoolOracle(cfg);
  const cn = await pool.getConnection();
  try {
    // El límite de tiempo por consulta necesita cliente Oracle 18 o superior (o el modo thin).
    if (oracledb.thin || oracledb.oracleClientVersion >= 1800000000) cn.callTimeout = cfg.oracle.timeoutMs;
    const r = await cn.execute(sql, binds, { outFormat: oracledb.OUT_FORMAT_OBJECT, maxRows: 0 });
    return r.rows.map(normalizarFila);
  } finally {
    await cn.close();
  }
}

// ---------------------------------------------------------------- MySQL (logística)

let poolMysql = null;

function obtenerPoolMysql(cfg) {
  if (poolMysql) return poolMysql;
  const m = cfg.mysql;
  if (!m.usuario) throw new Error('Faltan MYSQL_USUARIO / MYSQL_CLAVE en server/.env.');
  poolMysql = mysql.createPool({
    host: m.host, port: m.puerto, user: m.usuario, password: m.clave, database: m.base,
    connectionLimit: 4, dateStrings: true, supportBigNumbers: true, bigNumberStrings: false, decimalNumbers: true,
    connectTimeout: 15000, charset: 'utf8mb4',
  });
  return poolMysql;
}

export const consultarMysql = (cfg, sql, params = []) => conReintento(() => leerMysql(cfg, sql, params));

async function leerMysql(cfg, sql, params) {
  const [filas] = await obtenerPoolMysql(cfg).query({ sql, values: params, timeout: cfg.mysql.timeoutMs });
  return filas.map((f) => normalizarFila({ ...f }));
}

// ---------------------------------------------------------------- estado

export function infoBases(cfg) {
  return {
    oracle: { dsn: cfg.oracle.dsn, esquema: cfg.oracle.esquema, usuario: cfg.oracle.usuario || null, modo: modoOracle ?? (cfg.oracle.cliente ? 'thick' : 'thin') },
    mysql: { servidor: `${cfg.mysql.host}:${cfg.mysql.puerto}`, base: cfg.mysql.base, usuario: cfg.mysql.usuario || null },
  };
}

export async function cerrarBases() {
  await Promise.allSettled([poolOracle?.close(5), poolMysql?.end()]);
  poolOracle = null; poolMysql = null;
}
