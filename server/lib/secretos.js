// Valores cifrados del .env con DPAPI de Windows, alcance "equipo" (LocalMachine).
//
// Un valor cifrado se escribe como  CLAVE=dpapi:<base64>.  Solo se puede descifrar en el mismo equipo donde se cifró:
// una copia del .env llevada a otra máquina no sirve. Sumado a los permisos del archivo (solo administradores,
// SYSTEM y la cuenta del servicio), las credenciales no quedan legibles en texto plano.
//
// Node no trae DPAPI: se usa PowerShell (System.Security.Cryptography.ProtectedData). Los valores viajan por la
// entrada estándar en base64, nunca en la línea de comandos.

import { execFileSync } from 'node:child_process';

export const PREFIJO = 'dpapi:';
// Entropía propia de la app: un valor cifrado por otra aplicación con DPAPI no se descifra acá, y viceversa.
const ENTROPIA = 'THSA.ControlDeDescargas.env.v1';

/** Claves del .env que se cifran. */
export const CLAVES_SECRETAS = ['ORACLE_USUARIO', 'ORACLE_CLAVE', 'MYSQL_USUARIO', 'MYSQL_CLAVE', 'JWT_SECRET', 'ENTRA_CLIENT_SECRET'];

const esCifrado = (v) => typeof v === 'string' && v.startsWith(PREFIJO);

function powershell(operacion, valores) {
  if (process.platform !== 'win32') throw new Error('Los valores "dpapi:" del .env solo se pueden usar en Windows.');
  const script = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Security
$entropia = [Text.Encoding]::UTF8.GetBytes('${ENTROPIA}')
$alcance = [Security.Cryptography.DataProtectionScope]::LocalMachine
$entrada = [Console]::In.ReadToEnd() | ConvertFrom-Json
$salida = @(foreach ($v in $entrada) {
  $b = [Convert]::FromBase64String($v)
  ${operacion === 'cifrar'
    ? '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $entropia, $alcance))'
    : '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $entropia, $alcance))'}
})
ConvertTo-Json -InputObject @($salida) -Compress`;
  let out;
  try {
    out = execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script], {
      input: JSON.stringify(valores), encoding: 'utf8', windowsHide: true, timeout: 180000, // en un servidor cargado, abrir PowerShell puede demorar minutos
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (e) {
    const detalle = String(e.stderr || e.message).split(/\r?\n/).find((l) => l.trim()) || e.message;
    throw new Error(operacion === 'cifrar'
      ? `No se pudieron cifrar los valores del .env (${detalle}).`
      : `No se pudieron descifrar los valores "dpapi:" del .env: solo se descifran en el equipo donde se cifraron (${detalle}).`);
  }
  return JSON.parse(out.trim() || '[]');
}

/** Cifra textos planos → ["dpapi:…", …]. */
export function cifrar(textos) {
  if (!textos.length) return [];
  const r = powershell('cifrar', textos.map((t) => Buffer.from(String(t), 'utf8').toString('base64')));
  return r.map((b) => PREFIJO + b);
}

/** Reemplaza en el objeto (por ejemplo process.env) los valores "dpapi:…" por su texto plano. Una sola llamada a PowerShell. */
export function descifrarEnLugar(obj) {
  const claves = Object.keys(obj).filter((k) => esCifrado(obj[k]));
  if (!claves.length) return 0;
  const r = powershell('descifrar', claves.map((k) => obj[k].slice(PREFIJO.length)));
  claves.forEach((k, i) => { obj[k] = Buffer.from(r[i], 'base64').toString('utf8'); });
  return claves.length;
}
