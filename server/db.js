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

// superadmin: acceso completo. usuario: consulta el control, sin las parametrizaciones técnicas (services/roles.js).
const COLUMNAS_USUARIOS = `
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  nombre TEXT,
  rol TEXT NOT NULL DEFAULT 'usuario' CHECK (rol IN ('superadmin', 'usuario')),
  rol_manual INTEGER NOT NULL DEFAULT 0,      -- 0 = el rol sale del departamento de Entra en cada ingreso
  departamento TEXT,
  activo INTEGER NOT NULL DEFAULT 1,
  password_hash TEXT,                         -- null = entra solo con Microsoft
  entra_oid TEXT,
  ultimo_login_entra TEXT,
  alta_origen TEXT,                           -- directorio | manual | automatica | consola
  creado TEXT NOT NULL DEFAULT (datetime('now'))
`;

/** Hasta la versión 0.4 el perfil con acceso completo se llamaba "admin". SQLite no permite cambiar el CHECK: se rehace la tabla. */
function migrarRoles() {
  const tabla = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'usuarios'").get();
  if (!tabla || tabla.sql.includes("'superadmin'")) return;
  const campos = db.prepare("SELECT name FROM pragma_table_info('usuarios')").all().map((c) => c.name);
  db.transaction(() => {
    db.exec(`CREATE TABLE usuarios_nueva (${COLUMNAS_USUARIOS})`);
    db.exec(`INSERT INTO usuarios_nueva (${campos.join(', ')})
      SELECT ${campos.map((c) => (c === 'rol' ? "CASE rol WHEN 'admin' THEN 'superadmin' ELSE 'usuario' END" : c)).join(', ')} FROM usuarios`);
    db.exec('DROP TABLE usuarios; ALTER TABLE usuarios_nueva RENAME TO usuarios;');
    // Todo el equipo de Tecnología es superadmin: también quien ya había entrado como usuario (salvo un perfil fijado a
    // mano) y aunque la lista de departamentos se haya guardado en la pantalla antes de sumar Tecnología.
    const esTecnologia = (s) => String(s || '').normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().includes('tecnologia');
    const subir = db.prepare("UPDATE usuarios SET rol = 'superadmin' WHERE id = ?");
    for (const u of db.prepare("SELECT id, departamento FROM usuarios WHERE rol = 'usuario' AND rol_manual = 0").all()) {
      if (esTecnologia(u.departamento)) subir.run(u.id);
    }
    const deptos = db.prepare("SELECT valor FROM config WHERE clave = 'admin_departamentos'").get()?.valor;
    if (deptos && !esTecnologia(deptos)) db.prepare("UPDATE config SET valor = ? WHERE clave = 'admin_departamentos'").run(`${deptos}, Tecnología`);
  }).immediate();
  console.log('Base actualizada: los administradores pasaron al perfil superadmin.');
}

export function getDb() {
  if (db) return db;
  const dir = process.env.DATA_DIR || path.join(AQUI, 'data');
  fs.mkdirSync(dir, { recursive: true });
  db = new Database(path.join(dir, 'control-descargas.db'));
  db.pragma('journal_mode = WAL');
  migrarRoles();
  db.exec(`
    CREATE TABLE IF NOT EXISTS usuarios (${COLUMNAS_USUARIOS});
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
