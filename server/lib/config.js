// Configuración por variables de entorno (archivo server/.env opcional, formato CLAVE=valor).

import { readFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const raiz = dirname(dirname(fileURLToPath(import.meta.url)));
const archivoEnv = join(raiz, '.env');
if (existsSync(archivoEnv)) {
  for (const linea of readFileSync(archivoEnv, 'utf8').split(/\r?\n/)) {
    const m = linea.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^"(.*)"$/, '$1');
  }
}

const env = (k, def) => process.env[k] ?? def;
const conBarra = (p) => (p.endsWith('/') || p.endsWith('\\') ? p : p + '/');

export const config = {
  puerto: Number(env('PUERTO', env('PORT', 3080))),
  host: env('HOST', '127.0.0.1'),
  rutaBase: conBarra(env('RUTA_QVD_BASE', '//SRV-QV/D-QV/QLIKVIEW/APPS/COMMON/DATA/_BASE/')),
  rutaMySql: conBarra(env('RUTA_QVD_LOGISTICA', '//SRV-QV/D-QV/QLIKVIEW/APPS/COMMON/DATA/_BASE/MYSQL/LOGISTICA/')),
  rutaExclusiones: env('RUTA_EXCLUSIONES', '//SRV-QV/D-QV/QLIKVIEW/APPS/INTERFACES/CONTROL DE DESCARGAS/Filtro de CP.xlsx'),
  diasAtras: Number(env('DIAS_ATRAS', 100)),          // vDaysBack
  diasGracia: Number(env('DIAS_GRACIA', 10)),         // vDateF = vDateFrom + 10
  margenEgresos: Number(env('MARGEN_EGRESOS', 60)),   // días antes de la ventana que se leen de egresos
  minutosRecalculo: Number(env('MINUTOS_RECALCULO', 15)),
  rutaApp: join(dirname(raiz), 'app'),
  // Detrás de IIS en el mismo equipo: confiar solo en el proxy local (loopback).
  trustProxy: env('TRUST_PROXY', 'loopback'),
};
