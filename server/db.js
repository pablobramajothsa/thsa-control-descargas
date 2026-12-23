/**
 * Base SQLite de Control de Descargas (usuarios, configuración y auditoría; los datos del control salen de los QVD).
 *
 * usuarios  : modelo del estándar SSO THSA (§9): entra_oid y password_hash opcionales.
 * config    : parámetros administrables (SSO, reglas de rol, plan). Precede a las variables de entorno.
 * auditoria : quién cambió qué.
 * planillas_exclusiones : cada planilla cargada, con el archivo original; el control usa la activa.
 */
import Database from 'better-sqlite3';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const AQUI = path.dirname(fileURLToPath(import.meta.url));
let db;

export function getDb() {
  if (db) return db;
  const dir = process.env.DATA_DIR || path.join(AQUI, 'data');
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(path.join(dir, 'control-descargas.db'));
  db.pragma('journal_mode = WAL');
  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE COLLATE NOCASE,
      nombre TEXT,
      rol TEXT NOT NULL DEFAULT 'usuario' CHECK (rol IN ('admin', 'usuario')),
      rol_manual INTEGER NOT NULL DEFAULT 0,      -- 0 = el rol sale del departamento de Entra en cada ingreso
      departamento TEXT,
      activo INTEGER NOT NULL DEFAULT 1,
      password_hash TEXT,                         -- null = entra solo con Microsoft
      entra_oid TEXT,
      ultimo_login_entra TEXT,
      alta_origen TEXT,                           -- directorio | manual | automatica | consola
      creado TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_usuarios_oid ON usuarios(entra_oid) WHERE entra_oid IS NOT NULL;
    CREATE TABLE IF NOT EXISTS config (clave TEXT PRIMARY KEY, valor TEXT, descripcion TEXT);
    CREATE TABLE IF NOT EXISTS auditoria (
      id INTEGER PRIMARY KEY AUTOINCREMENT, fecha TEXT NOT NULL DEFAULT (datetime('now')),
      usuario TEXT, accion TEXT NOT NULL, detalle TEXT
    );
    CREATE TABLE IF NOT EXISTS planillas_exclusiones (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      fecha TEXT NOT NULL DEFAULT (datetime('now')),
      usuario TEXT,
      origen TEXT NOT NULL,                       -- pantalla | consola
      archivo TEXT NOT NULL,
      contenido BLOB NOT NULL,                    -- el .xlsx original
      total INTEGER NOT NULL, aplicables INTEGER NOT NULL, sin_aplicar INTEGER NOT NULL,
      activa INTEGER NOT NULL DEFAULT 0
    );
    CREATE UNIQUE INDEX IF NOT EXISTS ux_planilla_activa ON planillas_exclusiones(activa) WHERE activa = 1;
  `);
  return db;
}

export function getConfig(clave) {
  try { return String(getDb().prepare('SELECT valor FROM config WHERE clave = ?').get(clave)?.valor ?? '').trim(); }
  catch { return ''; }
}

export function setConfig(clave, valor, descripcion) {
  getDb().prepare(
    `INSERT INTO config (clave, valor, descripcion) VALUES (?, ?, ?)
     ON CONFLICT(clave) DO UPDATE SET valor = excluded.valor`
  ).run(clave, String(valor ?? '').trim(), descripcion || null);
}

/** Registra un cambio. Nunca guarda secretos: quien llama manda solo lo que se puede ver. */
export function auditar(usuario, accion, detalle) {
  try {
    getDb().prepare('INSERT INTO auditoria (usuario, accion, detalle) VALUES (?, ?, ?)')
      .run(usuario || null, accion, detalle ? JSON.stringify(detalle).slice(0, 2000) : null);
  } catch { /* la auditoría no debe frenar la operación */ }
}
