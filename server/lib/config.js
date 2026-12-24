// Configuración por variables de entorno (archivo server/.env opcional, formato CLAVE=valor).

import { appendFileSync, readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { descifrarEnLugar } from './secretos.js';

const raiz = dirname(dirname(fileURLToPath(import.meta.url)));
const archivoEnv = join(raiz, '.env');
if (existsSync(archivoEnv)) {
  for (const linea of readFileSync(archivoEnv, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

// Usuarios, claves y secretos pueden estar cifrados con DPAPI ("dpapi:…", ver secretos.js y npm run cifrar-env).
try {
  descifrarEnLugar(process.env);
} catch (e) {
  // Todavía no arrancó log.js: sin esto, el servidor se cerraría sin dejar rastro en el registro.
  const log = (process.env.LOG_FILE || '').trim();
  if (log) try { appendFileSync(log, `${new Date().toISOString()} ERROR No arrancó: ${e.message}\n`); } catch { /* queda en la consola */ }
  throw e;
}

const env = (k, def) => process.env[k] ?? def;

export const config = {
  puerto: Number(env('PUERTO', env('PORT', 3080))),
  host: env('HOST', '127.0.0.1'),
  // Oracle de Algoritmo (ALG). DSN: host:puerto/servicio, host:puerto:SID o alias de tnsnames.
  oracle: {
    dsn: env('ORACLE_DSN', '192.168.16.4:1521/BASE'),
    usuario: env('ORACLE_USUARIO', ''),
    clave: env('ORACLE_CLAVE', ''),
    esquema: env('ORACLE_ESQUEMA', 'SYSADMIN'),
    cliente: env('ORACLE_CLIENTE', ''),               // carpeta del Oracle Instant Client (Oracle 11g lo necesita)
    timeoutMs: Number(env('ORACLE_TIMEOUT_MS', 300000)),
  },
  // MySQL de logística: STOP, Williams (williamsDischarge_v9), CPE de AFIP y especies.
  mysql: {
    host: env('MYSQL_HOST', '192.168.16.14'),
    puerto: Number(env('MYSQL_PUERTO', 3306)),
    usuario: env('MYSQL_USUARIO', ''),
    clave: env('MYSQL_CLAVE', ''),
    base: env('MYSQL_BASE', 'logistica'),
    timeoutMs: Number(env('MYSQL_TIMEOUT_MS', 300000)),
  },
  // Tablas de MySQL (el nombre distingue mayúsculas si el servidor es Linux).
  tablas: {
    stop: env('MYSQL_TABLA_STOP', 'stop'),
    stopHistorial: env('MYSQL_TABLA_STOP_HISTORIAL', 'stop_history,stopHistory').split(',').map((x) => x.trim()).filter(Boolean),
    williams: env('MYSQL_TABLA_WILLIAMS', 'williamsDischarge_v9'),
    cpe: env('MYSQL_TABLA_CPE', 'cpe'),
    especies: env('MYSQL_TABLA_ESPECIES', 'species'),
  },
  rutaExclusiones: env('RUTA_EXCLUSIONES', '//SRV-QV/D-QV/QLIKVIEW/APPS/INTERFACES/CONTROL DE DESCARGAS/Filtro de CP.xlsx'),
  diasAtras: Number(env('DIAS_ATRAS', 100)),          // vDaysBack
  diasGracia: Number(env('DIAS_GRACIA', 10)),         // vDateF = vDateFrom + 10
  margenEgresos: Number(env('MARGEN_EGRESOS', 60)),   // días antes de la ventana que se leen de egresos
  minutosRecalculo: Number(env('MINUTOS_RECALCULO', 15)),
  rutaApp: join(dirname(raiz), 'app'),
  // Detrás de IIS en el mismo equipo: confiar solo en el proxy local (loopback).
  trustProxy: env('TRUST_PROXY', 'loopback'),
};
