/**
 * Imprime cuántos usuarios activos hay (0 si la base todavía no existe). Lo usa el instalador para saber si tiene que
 * pedir el primer administrador. Uso: node scripts/contarUsuarios.js [carpeta de datos, por defecto data]
 */
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import Database from 'better-sqlite3';

const ruta = resolve(process.argv[2] || 'data', 'control-descargas.db');
let n = 0;
if (existsSync(ruta)) {
  try {
    const db = new Database(ruta, { readonly: true, fileMustExist: true });
    n = db.prepare('SELECT COUNT(*) AS n FROM usuarios WHERE activo = 1').get().n;
    db.close();
  } catch { n = 0; } // base sin tablas todavía
}
console.log(n);
