/**
 * /api/auth: ingreso por contraseña (convive con el SSO, §2), sesión actual y rutas de Entra
 * (/api/auth/entra/{estado,inicio,callback,cliente}, §4 y §14).
 */
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { getDb, auditar } from '../db.js';
import { firmarSesion, requireAuth } from '../middleware/auth.js';
import { altaAutomatica, esDeLaEmpresa, gruposSuperadmin, rolSugerido } from '../services/roles.js';
import {
  cfg, configurado, activo, faltantes, urlDeInicio, consumirEstado, canjearCodigo,
  validarIdToken, identidadDe, perfilDeGraph, gruposDeGraph, rutaLogin,
} from '../services/entraId.js';

const router = Router();

// ── Contraseña ──────────────────────────────────────────────────────────────
const intentos = new Map(); // freno simple contra fuerza bruta: 10 intentos fallidos cada 15 min por IP
router.post('/login', (req, res) => {
  const ip = req.ip || 'x';
  const reg = intentos.get(ip) || { n: 0, desde: Date.now() };
  if (Date.now() - reg.desde > 15 * 60 * 1000) { reg.n = 0; reg.desde = Date.now(); }
  if (reg.n >= 10) return res.status(429).json({ error: 'Demasiados intentos. Esperá unos minutos.' });

  const email = String(req.body?.email || '').trim().toLowerCase();
  const password = String(req.body?.password || '');
  const u = email ? getDb().prepare('SELECT * FROM usuarios WHERE email = ?').get(email) : null;
  if (!u || !u.password_hash || !bcrypt.compareSync(password, u.password_hash)) {
    reg.n++; intentos.set(ip, reg);
    return res.status(401).json({ error: 'El correo o la contraseña no son correctos.' });
  }
  if (!u.activo) return res.status(403).json({ error: 'Tu usuario está desactivado. Consultá con Sistemas.' });
  intentos.delete(ip);
  auditar(u.email, 'login', { origen: 'contraseña' });
  res.json({ token: firmarSesion(u) });
});

router.get('/yo', requireAuth, (req, res) => {
  const u = req.user;
  res.json({ id: u.id, email: u.email, nombre: u.nombre, rol: u.rol, departamento: u.departamento });
});

// ── Microsoft (Entra ID) ────────────────────────────────────────────────────
function volver(res, params) {
  return res.redirect(`${rutaLogin()}#${new URLSearchParams(params).toString()}`);
}

router.get('/entra/estado', (req, res) => {
  res.json({ configurado: configurado(), activo: activo(), faltan: configurado() ? [] : faltantes() });
});

router.get('/entra/inicio', (req, res) => {
  if (!configurado()) {
    return res.status(503).json({ error: activo() ? 'El inicio de sesión con Microsoft no está configurado en este servidor.' : 'El inicio de sesión con Microsoft está desactivado en este servidor.', faltan: faltantes() });
  }
  res.json({ url: urlDeInicio({ silencioso: req.query.silencioso === '1' }) });
});

router.get('/entra/cliente', (req, res) => {
  const c = cfg();
  res.json({ tenantId: c.tenant || null, clientId: c.clientId || null });
});

router.get('/entra/callback', async (req, res) => {
  if (!configurado()) return volver(res, { error: 'no_configurado' });
  const { code, state, error, error_description: desc } = req.query;
  if (error) {
    const d = state ? consumirEstado(String(state)) : null;
    if (d?.silencioso) return volver(res, { sso: 'no_disponible' });
    console.error('[ENTRA] Microsoft devolvió error:', error, desc);
    return volver(res, { error: 'microsoft' });
  }
  const dato = state ? consumirEstado(String(state)) : null;
  if (!dato) return volver(res, { error: 'estado_invalido' });
  if (!code) return volver(res, { error: 'sin_codigo' });

  try {
    const tokens = await canjearCodigo(String(code), dato.verifier);
    const claims = await validarIdToken(tokens.id_token, dato.nonce);
    const ident = identidadDe(claims);
    if (!ident.email) return volver(res, { error: 'sin_email' });

    let perfil = {};
    try { perfil = await perfilDeGraph(tokens.access_token); }
    catch (e) { console.warn('[ENTRA] No se pudo leer el departamento en Graph:', e.message); }

    let grupos = [], gruposLeidos = true;
    if (gruposSuperadmin().length) {
      try { grupos = await gruposDeGraph(tokens.access_token); }
      catch (e) { gruposLeidos = false; console.warn('[ENTRA] No se pudieron leer los grupos en Graph:', e.message); }
    }

    const db = getDb();
    let u = ident.oid ? db.prepare('SELECT * FROM usuarios WHERE entra_oid = ?').get(ident.oid) : null;
    if (!u) {
      u = db.prepare('SELECT * FROM usuarios WHERE email = ?').get(ident.email);
      if (u && ident.oid && !u.entra_oid) db.prepare('UPDATE usuarios SET entra_oid = ? WHERE id = ?').run(ident.oid, u.id);
    }
    if (!u) {
      if (!altaAutomatica()) return volver(res, { error: 'no_habilitado', email: ident.email });
      // El alta automática es para todas las personas del dominio de la empresa. A un invitado externo o a una cuenta de
      // otro dominio la tiene que dar de alta un superadmin.
      if (!esDeLaEmpresa(ident, perfil)) {
        console.warn(`[ENTRA] Alta automática rechazada para ${ident.email}: no es una cuenta del dominio de la empresa (tipo "${perfil.tipo || 'desconocido'}").`);
        return volver(res, { error: 'no_habilitado', email: ident.email });
      }
      const rol = rolSugerido(perfil.departamento, ident.email, grupos);
      const r = db.prepare(`INSERT INTO usuarios (email, nombre, rol, departamento, entra_oid, alta_origen)
                            VALUES (?, ?, ?, ?, ?, 'automatica')`)
        .run(ident.email, ident.nombre || perfil.nombre || ident.email, rol, perfil.departamento || null, ident.oid);
      u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(r.lastInsertRowid);
      auditar(u.email, 'alta_automatica', { rol, departamento: perfil.departamento || null });
    }
    if (!u.activo) return volver(res, { error: 'desactivado', email: ident.email });

    // Rol automático: se recalcula con el departamento vigente en cada ingreso, salvo que un
    // superadmin lo haya fijado a mano.
    if (!u.rol_manual && perfil.departamento !== undefined) {
      let rol = rolSugerido(perfil.departamento, u.email, grupos);
      if (!gruposLeidos && u.rol === 'superadmin') rol = u.rol; // sin saber sus grupos no se le quita el perfil
      db.prepare('UPDATE usuarios SET rol = ?, departamento = ? WHERE id = ?').run(rol, perfil.departamento || null, u.id);
      u.rol = rol;
    }
    db.prepare("UPDATE usuarios SET ultimo_login_entra = datetime('now'), nombre = COALESCE(NULLIF(nombre, ''), ?) WHERE id = ?")
      .run(ident.nombre || u.email, u.id);
    auditar(u.email, 'login', { origen: 'entra_id' });
    return volver(res, { token: firmarSesion(u) });
  } catch (e) {
    console.error('[ENTRA] Falló el inicio de sesión:', e.message);
    return volver(res, { error: 'fallo_validacion' });
  }
});

export default router;
