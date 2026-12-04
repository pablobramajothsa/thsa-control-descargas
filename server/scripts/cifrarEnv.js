/**
 * Cifra con DPAPI (alcance equipo) los usuarios, claves y secretos de server/.env que estén en texto plano.
 * Uso: npm run cifrar-env            (las claves de secretos.js: ORACLE_*, MYSQL_*, JWT_SECRET, ENTRA_CLIENT_SECRET)
 *      npm run cifrar-env -- CLAVE…  (otras claves)
 * Hay que correrlo en el equipo donde corre el servidor: lo cifrado solo se descifra en ese equipo.
 * No muestra ningún valor.
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { cifrar, descifrarEnLugar, CLAVES_SECRETAS, PREFIJO } from '../lib/secretos.js';

const archivo = join(dirname(dirname(fileURLToPath(import.meta.url))), '.env');
if (!existsSync(archivo)) { console.error(`No existe ${archivo}.`); process.exit(1); }
const claves = new Set(process.argv.slice(2).length ? process.argv.slice(2) : CLAVES_SECRETAS);

const texto = readFileSync(archivo, 'utf8');
const fin = texto.includes('\r\n') ? '\r\n' : '\n';
const lineas = texto.split(/\r?\n/);
const pendientes = []; // { i, clave, valor }
for (let i = 0; i < lineas.length; i++) {
  const m = lineas[i].match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
  if (!m || !claves.has(m[1])) continue;
  const valor = m[2].replace(/^"(.*)"$/, '$1');
  if (!valor || valor.startsWith(PREFIJO)) continue;
  pendientes.push({ i, clave: m[1], valor });
}
if (!pendientes.length) { console.log('No hay valores en texto plano para cifrar.'); process.exit(0); }

const cifrados = cifrar(pendientes.map((p) => p.valor));
// Antes de escribir, se comprueba que cada valor se descifra igual.
const prueba = Object.fromEntries(pendientes.map((p, n) => [p.clave, cifrados[n]]));
descifrarEnLugar(prueba);
if (pendientes.some((p) => prueba[p.clave] !== p.valor)) { console.error('La verificación del cifrado falló: no se modificó el .env.'); process.exit(1); }

pendientes.forEach((p, n) => { lineas[p.i] = `${p.clave}=${cifrados[n]}`; });
writeFileSync(archivo, lineas.join(fin), 'utf8'); // reescribe el contenido: el archivo conserva sus permisos
console.log(`Cifrados en ${archivo}: ${pendientes.map((p) => p.clave).join(', ')}.`);
