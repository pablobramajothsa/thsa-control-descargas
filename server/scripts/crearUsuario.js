/**
 * Alta de un usuario desde la consola (por ejemplo, el primer superadmin antes de configurar Microsoft).
 * Uso: npm run crear-usuario -- <email> "<nombre>" <superadmin|usuario> [contraseña]
 * La contraseña también puede venir en la variable CD_PASSWORD (así no queda en el historial de comandos).
 */
import '../lib/config.js'; // carga server/.env
import bcrypt from 'bcryptjs';
import { getDb } from '../db.js';
import { ROLES } from '../services/roles.js';

const [email, nombre, rolArg, passArg] = process.argv.slice(2);
const rol = rolArg === 'admin' ? 'superadmin' : rolArg; // nombre anterior del perfil
const password = passArg || process.env.CD_PASSWORD || '';
if (!email || !nombre || !ROLES.includes(rol)) {
  console.error('Uso: npm run crear-usuario -- <email> "<nombre>" <superadmin|usuario> [contraseña]');
  process.exit(1);
}
if (password && password.length < 10) { console.error('La contraseña tiene que tener al menos 10 caracteres.'); process.exit(1); }
const db = getDb();
const e = email.trim().toLowerCase();
const ya = db.prepare('SELECT id FROM usuarios WHERE email = ?').get(e);
const hash = password ? bcrypt.hashSync(password, 10) : null;
if (ya) {
  db.prepare('UPDATE usuarios SET nombre = ?, rol = ?, rol_manual = 1, activo = 1, password_hash = COALESCE(?, password_hash) WHERE id = ?').run(nombre, rol, hash, ya.id);
  console.log(`Usuario actualizado: ${e} (${rol})`);
} else {
  db.prepare("INSERT INTO usuarios (email, nombre, rol, rol_manual, password_hash, alta_origen) VALUES (?, ?, ?, 1, ?, 'consola')").run(e, nombre, rol, hash);
  console.log(`Usuario creado: ${e} (${rol})${hash ? ' con contraseña' : ', entra solo con Microsoft'}`);
}
