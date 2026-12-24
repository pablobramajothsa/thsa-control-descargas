/**
 * /api/admin y /api/usuarios (solo superadmin): configuración de Microsoft (SSO), reglas de rol
 * y alta, baja y modificación de usuarios (§8 y §10 del estándar SSO THSA). Copiado de ALG CORE.
 */
import { Router } from 'express';
import bcrypt from 'bcryptjs';
import { getDb, getConfig, setConfig, auditar } from '../db.js';
import { requireAuth, requireSuperadmin } from '../middleware/auth.js';
import { cfg, configurado, activo, faltantes, REDIRECT_URI, buscarEnDirectorio, probarConfiguracion } from '../services/entraId.js';
import { ROLES, departamentosAdmin, dominiosAcceso, gruposSuperadmin, altaAutomatica, rolSugerido } from '../services/roles.js';

const router = Router();

const txt = (v, max = 4000) => String(v ?? '').slice(0, max);
const GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const FECHA = /^\d{4}-\d{2}-\d{2}$/;

// ── Configuración de Microsoft (SSO) y reglas de rol ─────────────────────────────────────
const enmascarar = (s) => (s ? `••••••••${String(s).slice(-4)}` : '');
function estadoSso() {
  const c = cfg();
  const enBase = (k) => !!getConfig(k);
  const origen = (k, env) => (enBase(k) ? 'pantalla' : (process.env[env] ? 'entorno' : null));
  const vence = getConfig('entra_secret_vence') || (process.env.ENTRA_SECRET_VENCE || '').trim() || null;
  const hoy = new Date(new Date().toISOString().slice(0, 10) + 'T00:00:00Z');
  return {
    tenant_id: c.tenant, client_id: c.clientId, app_base_url: c.baseUrl,
    secret_configurado: !!c.clientSecret, secret_masked: enmascarar(c.clientSecret),
    origen: {
      tenant_id: origen('entra_tenant_id', 'ENTRA_TENANT_ID'), client_id: origen('entra_client_id', 'ENTRA_CLIENT_ID'),
      secret: origen('entra_client_secret', 'ENTRA_CLIENT_SECRET'), app_base_url: origen('app_base_url', 'APP_BASE_URL'),
    },
    secret_vence: vence,
    dias_para_vencer: vence ? Math.round((new Date(vence + 'T00:00:00Z') - hoy) / 86400000) : null,
    activo: activo(), configurado: configurado(), faltan: faltantes(), redirect_uri: c.baseUrl ? REDIRECT_URI() : null,
    admin_departamentos: departamentosAdmin().join(', '), superadmin_grupos: gruposSuperadmin().join(', '),
    dominios_acceso: dominiosAcceso().join(', '), alta_automatica: altaAutomatica(),
  };
}

router.get('/admin/entra-config', requireAuth, requireSuperadmin, (req, res) => res.json(estadoSso()));

router.put('/admin/entra-config', requireAuth, requireSuperadmin, (req, res) => {
  const { tenant_id, client_id, client_secret, app_base_url, secret_vence, admin_departamentos, superadmin_grupos, dominios_acceso, alta_automatica, entra_activo } = req.body || {};
  const s = (v) => String(v ?? '').trim();
  const partes = (v) => s(v).split(/[\s,;]+/).filter(Boolean);
  if (superadmin_grupos !== undefined && !partes(superadmin_grupos).every((g) => GUID.test(g))) return res.status(400).json({ error: 'Los grupos se indican por su Id. de objeto de Azure (un GUID), separados por coma.' });
  if (dominios_acceso !== undefined && (!partes(dominios_acceso).length || !partes(dominios_acceso).every((d) => /^@?[a-z0-9-]+(\.[a-z0-9-]+)+$/i.test(d)))) return res.status(400).json({ error: 'Indicá al menos un dominio válido, por ejemplo tomashnos.com.ar.' });
  if (tenant_id !== undefined && s(tenant_id) && !GUID.test(s(tenant_id))) return res.status(400).json({ error: 'El Id. de inquilino tiene que ser un GUID.' });
  if (client_id !== undefined && s(client_id) && !GUID.test(s(client_id))) return res.status(400).json({ error: 'El Id. de aplicación tiene que ser un GUID.' });
  if (app_base_url !== undefined && s(app_base_url)) {
    let u = null;
    try { u = new URL(s(app_base_url)); } catch { u = null; }
    if (!u) return res.status(400).json({ error: 'La dirección pública no es una URL válida.' });
    if (u.protocol !== 'https:' && u.hostname !== 'localhost') return res.status(400).json({ error: 'La dirección pública tiene que ser https (Microsoft no acepta http salvo en localhost).' });
  }
  if (secret_vence !== undefined && s(secret_vence) && !FECHA.test(s(secret_vence))) return res.status(400).json({ error: 'La fecha de vencimiento no es válida.' });
  if (admin_departamentos !== undefined && !s(admin_departamentos)) return res.status(400).json({ error: 'Indicá al menos un departamento con perfil superadmin.' });

  if (tenant_id !== undefined) setConfig('entra_tenant_id', s(tenant_id), 'Id. de inquilino de Entra ID');
  if (client_id !== undefined) setConfig('entra_client_id', s(client_id), 'Id. de aplicación de Entra ID');
  if (app_base_url !== undefined) setConfig('app_base_url', s(app_base_url).replace(/\/+$/, ''), 'Dirección pública de la app');
  if (secret_vence !== undefined) setConfig('entra_secret_vence', s(secret_vence), 'Vencimiento del secreto de Entra ID');
  if (client_secret !== undefined) setConfig('entra_client_secret', s(client_secret), 'Secreto de cliente de Entra ID (secreto)');
  if (admin_departamentos !== undefined) setConfig('admin_departamentos', s(admin_departamentos), 'Departamentos de Entra con perfil superadmin');
  if (superadmin_grupos !== undefined) setConfig('superadmin_grupos', partes(superadmin_grupos).join(', '), 'Grupos de Azure (Id. de objeto) con perfil superadmin');
  if (dominios_acceso !== undefined) setConfig('dominios_acceso', partes(dominios_acceso).join(', '), 'Dominios de correo que entran sin alta previa');
  if (entra_activo !== undefined) setConfig('entra_activo', entra_activo ? '1' : '0', 'Ingreso con Microsoft habilitado');
  if (alta_automatica !== undefined) setConfig('alta_automatica', alta_automatica ? '1' : '0', 'Alta automática como usuario al entrar con Microsoft');
  auditar(req.user.email, 'config_sso', {
    tenant_id, client_id, app_base_url, secret_vence, admin_departamentos, superadmin_grupos, dominios_acceso, alta_automatica, entra_activo,
    secreto: client_secret === undefined ? 'sin cambios' : (s(client_secret) ? 'cambiado' : 'borrado'),
  });
  res.json(estadoSso());
});

router.post('/admin/entra-config/probar', requireAuth, requireSuperadmin, async (req, res) => res.json(await probarConfiguracion()));

router.get('/admin/entra/directorio', requireAuth, requireSuperadmin, async (req, res) => {
  if (!configurado()) return res.status(503).json({ error: 'El ingreso con Microsoft no está configurado.', faltan: faltantes() });
  const buscar = String(req.query.buscar || '').trim();
  if (buscar.length < 2) return res.json({ resultados: [] });
  try {
    const db = getDb();
    const porEmail = db.prepare('SELECT id, activo FROM usuarios WHERE email = ?');
    const porOid = db.prepare('SELECT id, activo FROM usuarios WHERE entra_oid = ?');
    const resultados = (await buscarEnDirectorio(buscar)).map((p) => {
      const ya = porOid.get(p.oid) || porEmail.get(p.email) || null;
      return { ...p, yaEnApp: !!ya, usuarioId: ya?.id || null, rolSugerido: rolSugerido(p.departamento, p.email) };
    });
    res.json({ resultados });
  } catch (e) {
    if (e.tipo === 'permiso') {
      return res.status(403).json({
        error: 'Microsoft no autoriza a esta aplicación a leer el directorio. Hay que agregarle el permiso de APLICACIÓN '
          + '"User.ReadBasic.All" (Microsoft Graph) con consentimiento del administrador, en Entra → Registros de aplicaciones → Permisos de API.',
      });
    }
    console.error('[ENTRA] Búsqueda en el directorio falló:', e.message);
    res.status(502).json({ error: 'No se pudo consultar el directorio de Microsoft. El detalle quedó en el log del servidor.' });
  }
});

// ── ABM de usuarios (§10) ───────────────────────────────────────────────────────────────
router.get('/usuarios', requireAuth, requireSuperadmin, (req, res) => {
  const filas = getDb().prepare(`SELECT id, email, nombre, rol, rol_manual, departamento, activo, alta_origen, creado,
      ultimo_login_entra, entra_oid IS NOT NULL AS vinculado_entra, password_hash IS NOT NULL AS tiene_password
      FROM usuarios ORDER BY activo DESC, rol, nombre`).all();
  res.json(filas.map((u) => ({ ...u, vinculado_entra: !!u.vinculado_entra, tiene_password: !!u.tiene_password, activo: !!u.activo, rol_manual: !!u.rol_manual })));
});

router.post('/usuarios', requireAuth, requireSuperadmin, (req, res) => {
  const b = req.body || {};
  const email = String(b.email || '').trim().toLowerCase();
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return res.status(400).json({ error: 'El correo no es válido.' });
  const rol = b.rol && b.rol !== 'auto' ? String(b.rol) : null; // sin rol: automático, según el departamento
  if (rol && !ROLES.includes(rol)) return res.status(400).json({ error: 'Perfil inválido.' });
  const password = String(b.password || '');
  if (!password && !configurado()) return res.status(400).json({ error: 'Sin el ingreso con Microsoft configurado, el usuario necesita contraseña.' });
  if (password && password.length < 10) return res.status(400).json({ error: 'La contraseña tiene que tener al menos 10 caracteres.' });
  const db = getDb();
  if (b.entra_oid && db.prepare('SELECT 1 FROM usuarios WHERE entra_oid = ?').get(String(b.entra_oid))) {
    return res.status(409).json({ error: 'Esa cuenta de Microsoft ya está vinculada a otro usuario.' });
  }
  if (db.prepare('SELECT 1 FROM usuarios WHERE email = ?').get(email)) return res.status(409).json({ error: 'Ya existe un usuario con ese correo.' });
  const rolFinal = rol || rolSugerido(b.departamento, email);
  const r = db.prepare(`INSERT INTO usuarios (email, nombre, rol, rol_manual, departamento, password_hash, entra_oid, alta_origen)
                        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(email, txt(b.nombre, 120) || email, rolFinal, rol ? 1 : 0, txt(b.departamento, 120) || null,
      password ? bcrypt.hashSync(password, 10) : null, b.entra_oid ? String(b.entra_oid) : null, b.entra_oid ? 'directorio' : 'manual');
  auditar(req.user.email, 'alta_usuario', { email, rol: rolFinal, origen: b.entra_oid ? 'directorio' : 'manual' });
  res.status(201).json({ id: r.lastInsertRowid });
});

router.put('/usuarios/:id', requireAuth, requireSuperadmin, (req, res) => {
  const db = getDb();
  const id = Number(req.params.id);
  const u = db.prepare('SELECT * FROM usuarios WHERE id = ?').get(id);
  if (!u) return res.status(404).json({ error: 'No existe ese usuario.' });
  const b = req.body || {};
  const cambios = {};
  if (b.nombre !== undefined) cambios.nombre = txt(b.nombre, 120);
  if (b.email !== undefined) {
    const e = String(b.email).trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return res.status(400).json({ error: 'El correo no es válido.' });
    if (db.prepare('SELECT 1 FROM usuarios WHERE email = ? AND id <> ?').get(e, id)) return res.status(409).json({ error: 'Ya existe otro usuario con ese correo.' });
    cambios.email = e;
  }
  if (b.rol !== undefined) {
    if (b.rol === 'auto') { cambios.rol_manual = 0; cambios.rol = rolSugerido(u.departamento, u.email); }
    else if (ROLES.includes(b.rol)) { cambios.rol_manual = 1; cambios.rol = b.rol; }
    else return res.status(400).json({ error: 'Perfil inválido.' });
  }
  if (b.activo !== undefined) cambios.activo = b.activo ? 1 : 0;
  if (id === req.user.id && (cambios.activo === 0 || (cambios.rol && cambios.rol !== 'superadmin'))) {
    return res.status(400).json({ error: 'No podés quitarte el perfil superadmin ni desactivarte a vos mismo.' });
  }
  if (b.password !== undefined && b.password !== '') {
    if (String(b.password).length < 10) return res.status(400).json({ error: 'La contraseña tiene que tener al menos 10 caracteres.' });
    cambios.password_hash = bcrypt.hashSync(String(b.password), 10);
  }
  if (b.quitar_password) {
    if (!u.entra_oid && !configurado()) return res.status(400).json({ error: 'Sin contraseña ni Microsoft, el usuario no podría entrar.' });
    cambios.password_hash = null;
  }
  const claves = Object.keys(cambios);
  if (claves.length) {
    db.prepare(`UPDATE usuarios SET ${claves.map((c) => `${c} = ?`).join(', ')} WHERE id = ?`).run(...claves.map((c) => cambios[c]), id);
    const vis = { ...cambios };
    if ('password_hash' in vis) vis.password_hash = vis.password_hash ? 'cambiada' : 'quitada';
    auditar(req.user.email, 'modif_usuario', { id, email: u.email, ...vis });
  }
  res.json({ ok: true });
});

export default router;
