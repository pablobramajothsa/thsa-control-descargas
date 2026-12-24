/**
 * Sesión propia de la app: JWT { id, email, nombre, rol } por 24 h (estándar SSO THSA §5 y §14).
 *
 * En cada pedido se relee el usuario de la base: si un superadmin lo desactiva o le cambia
 * el rol, el cambio rige enseguida y no recién cuando vence el token.
 */
import crypto from 'crypto';
import jwt from 'jsonwebtoken';
import { getDb } from '../db.js';

export const JWT_SECRET = (() => {
  const v = (process.env.JWT_SECRET || '').trim();
  if (v) return v;
  if (process.env.NODE_ENV === 'production') {
    console.error('[FATAL] JWT_SECRET no está definido. Definilo en el entorno antes de arrancar.');
    process.exit(1);
  }
  console.warn('[AUTH] JWT_SECRET no definido: se usa uno efímero de desarrollo.');
  return crypto.randomBytes(48).toString('hex');
})();

export function firmarSesion(u) {
  return jwt.sign({ id: u.id, email: u.email, nombre: u.nombre, rol: u.rol }, JWT_SECRET, { expiresIn: '24h' });
}

export function requireAuth(req, res, next) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) return res.status(401).json({ error: 'Tenés que iniciar sesión.' });
  try {
    const t = jwt.verify(h.slice(7), JWT_SECRET);
    const u = getDb().prepare('SELECT id, email, nombre, rol, activo, departamento FROM usuarios WHERE id = ?').get(t.id);
    if (!u || !u.activo) return res.status(401).json({ error: 'Tu usuario no está habilitado.' });
    req.user = u;
    next();
  } catch {
    return res.status(401).json({ error: 'La sesión venció. Volvé a iniciar sesión.' });
  }
}

export function requireSuperadmin(req, res, next) {
  if (req.user?.rol !== 'superadmin') return res.status(403).json({ error: 'Tu perfil no tiene acceso a esta función: es solo para superadmin.' });
  next();
}
