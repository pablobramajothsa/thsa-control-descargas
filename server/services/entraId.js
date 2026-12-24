/**
 * Inicio de sesión con Entra ID según el estándar SSO THSA (implementación de referencia:
 * Gestión de Negocios / Calculadora de Negocios).
 *
 * Código de autorización + PKCE con cliente confidencial: el secreto vive solo en el servidor.
 * Configuración en caliente: se lee en cada uso (primero la base, después las variables de entorno).
 *
 * Diferencia con el estándar: el scope de login suma User.Read (delegado, sin consentimiento de
 * administrador) para leer el departamento de la persona en Graph. Con eso la app decide el rol:
 * Sistemas o Tecnología = superadmin, el resto = usuario.
 */
import crypto from 'crypto';
import { getConfig } from '../db.js';

const SCOPE = 'openid profile email User.Read';

export function cfg() {
  return {
    tenant: getConfig('entra_tenant_id') || (process.env.ENTRA_TENANT_ID || '').trim(),
    clientId: getConfig('entra_client_id') || (process.env.ENTRA_CLIENT_ID || '').trim(),
    clientSecret: getConfig('entra_client_secret') || (process.env.ENTRA_CLIENT_SECRET || '').trim(),
    baseUrl: (getConfig('app_base_url') || (process.env.APP_BASE_URL || '').trim()).replace(/\/+$/, ''),
  };
}

/** Interruptor del ingreso con Microsoft: permite dejar todo cargado y habilitarlo recién cuando la
 *  URI de redirección esté registrada en Entra (por ejemplo, al publicar en el servidor de testing). */
export function activo() {
  const v = getConfig('entra_activo') || (process.env.ENTRA_ACTIVO || '1').trim();
  return v !== '0';
}

export function configurado() {
  const c = cfg();
  return activo() && !!(c.tenant && c.clientId && c.clientSecret && c.baseUrl);
}

export function faltantes() {
  const c = cfg();
  const f = [];
  if (!c.tenant) f.push('Id. de inquilino');
  if (!c.clientId) f.push('Id. de aplicación');
  if (!c.clientSecret) f.push('Secreto');
  if (!c.baseUrl) f.push('Dirección pública de la app');
  return f;
}

export const REDIRECT_URI = () => `${cfg().baseUrl}/api/auth/entra/callback`;
/** Ruta de vuelta al front: respeta si la app vive en un subdirectorio (IIS). */
export function rutaLogin() {
  try { return `${new URL(cfg().baseUrl).pathname.replace(/\/+$/, '')}/login`; } catch { return '/login'; }
}

const AUTORIZAR = () => `https://login.microsoftonline.com/${cfg().tenant}/oauth2/v2.0/authorize`;
const TOKEN = () => `https://login.microsoftonline.com/${cfg().tenant}/oauth2/v2.0/token`;
const JWKS = () => `https://login.microsoftonline.com/${cfg().tenant}/discovery/v2.0/keys`;
const EMISOR = (tid) => `https://login.microsoftonline.com/${tid}/v2.0`;

// state, nonce y verifier: en memoria, un solo uso, 10 minutos.
const enCurso = new Map();
const VIDA_MS = 10 * 60 * 1000;
function limpiarVencidos() {
  const ahora = Date.now();
  for (const [k, v] of enCurso) if (ahora - v.creado > VIDA_MS) enCurso.delete(k);
}
const b64url = (buf) => buf.toString('base64url');

export function urlDeInicio({ silencioso = false } = {}) {
  limpiarVencidos();
  const state = b64url(crypto.randomBytes(24));
  const nonce = b64url(crypto.randomBytes(24));
  const verifier = b64url(crypto.randomBytes(32));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  enCurso.set(state, { nonce, verifier, silencioso, creado: Date.now() });
  const q = new URLSearchParams({
    client_id: cfg().clientId, response_type: 'code', redirect_uri: REDIRECT_URI(), response_mode: 'query',
    scope: SCOPE, state, nonce, code_challenge: challenge, code_challenge_method: 'S256',
  });
  // Silencioso: sin pantallas. Con el botón: siempre deja elegir la cuenta, para no quedar atado a una cuenta
  // personal o de otra organización abierta en el navegador (error AADSTS50020 en una app de un solo inquilino).
  q.set('prompt', silencioso ? 'none' : 'select_account');
  return `${AUTORIZAR()}?${q.toString()}`;
}

export function consumirEstado(state) {
  limpiarVencidos();
  const d = enCurso.get(state);
  if (d) enCurso.delete(state);
  return d || null;
}

export async function canjearCodigo(code, verifier) {
  const c = cfg();
  const r = await fetch(TOKEN(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'authorization_code',
      code, redirect_uri: REDIRECT_URI(), code_verifier: verifier, scope: SCOPE,
    }).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error_description || j.error || `Microsoft respondió ${r.status}`);
    e.codigo = j.error;
    throw e;
  }
  return j;
}

let cacheJwks = { claves: null, vence: 0, tenant: null };
async function clavePara(kid) {
  if (cacheJwks.claves && Date.now() < cacheJwks.vence && cacheJwks.tenant === cfg().tenant) {
    const k = cacheJwks.claves.find((x) => x.kid === kid);
    if (k) return k;
  }
  const r = await fetch(JWKS());
  if (!r.ok) throw new Error('No se pudieron obtener las claves públicas de Microsoft');
  const { keys } = await r.json();
  cacheJwks = { claves: keys, vence: Date.now() + 60 * 60 * 1000, tenant: cfg().tenant };
  const k = keys.find((x) => x.kid === kid);
  if (!k) throw new Error('El token viene firmado con una clave que Microsoft no reconoce');
  return k;
}

/** Firma RS256 contra JWKS, aud, tid, iss, exp y nonce (§5). Si algo no cierra, tira. */
export async function validarIdToken(idToken, nonceEsperado) {
  const p = String(idToken || '').split('.');
  if (p.length !== 3) throw new Error('El id_token no tiene el formato esperado');
  const cab = JSON.parse(Buffer.from(p[0], 'base64url').toString('utf8'));
  const cuerpo = JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8'));
  if (cab.alg !== 'RS256') throw new Error(`Algoritmo de firma inesperado: ${cab.alg}`);
  const pub = crypto.createPublicKey({ key: await clavePara(cab.kid), format: 'jwk' });
  const ok = crypto.verify('RSA-SHA256', Buffer.from(`${p[0]}.${p[1]}`), pub, Buffer.from(p[2], 'base64url'));
  if (!ok) throw new Error('La firma del token no es válida');
  const c = cfg();
  const ahora = Math.floor(Date.now() / 1000);
  if (cuerpo.aud !== c.clientId) throw new Error('El token no fue emitido para esta aplicación');
  if (cuerpo.tid !== c.tenant) throw new Error('El token es de otra organización');
  if (cuerpo.iss !== EMISOR(cuerpo.tid)) throw new Error('Emisor inesperado');
  if (typeof cuerpo.exp !== 'number' || cuerpo.exp < ahora - 60) throw new Error('El token está vencido');
  if (nonceEsperado && cuerpo.nonce !== nonceEsperado) throw new Error('El nonce no coincide');
  return cuerpo;
}

export function identidadDe(claims) {
  const email = claims.email || claims.preferred_username || claims.upn || '';
  return { email: String(email).trim().toLowerCase(), usuario: String(claims.preferred_username || '').trim().toLowerCase(), oid: claims.oid || null, nombre: claims.name || null };
}

/** Departamento y cargo de la persona (Graph /me con el token delegado del login). */
export async function perfilDeGraph(accessToken) {
  if (!accessToken) return {};
  const r = await fetch('https://graph.microsoft.com/v1.0/me?$select=displayName,department,jobTitle,mail,userPrincipalName,userType', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  if (!r.ok) throw new Error(`Graph /me respondió ${r.status}`);
  const j = await r.json();
  return {
    departamento: String(j.department || '').trim(), cargo: String(j.jobTitle || '').trim(), nombre: j.displayName || '',
    // 'Member' = persona de la organización; 'Guest' = invitado externo (proveedor, consultor) agregado al inquilino.
    tipo: String(j.userType || ''),
    mail: String(j.mail || ''), usuario: String(j.userPrincipalName || ''),
  };
}

/** Ids. de los grupos de la persona, directos o heredados. Alcanza con User.Read: Graph devuelve solo el id. */
export async function gruposDeGraph(accessToken) {
  const ids = [];
  let url = 'https://graph.microsoft.com/v1.0/me/transitiveMemberOf?$select=id&$top=999';
  while (url) {
    const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!r.ok) throw new Error(`Graph /me/transitiveMemberOf respondió ${r.status}`);
    const j = await r.json();
    for (const g of j.value || []) ids.push(g.id);
    url = j['@odata.nextLink'] || null;
  }
  return ids;
}

// ── Directorio (alta de usuarios eligiendo de la empresa, §10) ──────────────
let cacheToken = { valor: null, vence: 0, clave: null };
async function tokenDeAplicacion() {
  const c = cfg();
  const clave = `${c.tenant}|${c.clientId}`;
  if (cacheToken.valor && Date.now() < cacheToken.vence && cacheToken.clave === clave) return cacheToken.valor;
  const r = await fetch(TOKEN(), {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials',
      scope: 'https://graph.microsoft.com/.default',
    }).toString(),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j.error_description || j.error || `Microsoft respondió ${r.status}`);
    e.tipo = 'token';
    throw e;
  }
  cacheToken = { valor: j.access_token, vence: Date.now() + Math.max(60, (j.expires_in || 3600) - 60) * 1000, clave };
  return j.access_token;
}

export async function buscarEnDirectorio(texto, limite = 15) {
  const q = String(texto || '').trim();
  if (q.length < 2) return [];
  const token = await tokenDeAplicacion();
  const term = q.replace(/"/g, '');
  const url = 'https://graph.microsoft.com/v1.0/users'
    + `?$search=${encodeURIComponent(`"displayName:${term}" OR "mail:${term}" OR "userPrincipalName:${term}"`)}`
    + '&$select=id,displayName,mail,userPrincipalName,jobTitle,department,accountEnabled'
    + `&$top=${Math.min(50, Math.max(1, limite))}`;
  const r = await fetch(url, { headers: { Authorization: `Bearer ${token}`, ConsistencyLevel: 'eventual' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(j?.error?.message || `Graph respondió ${r.status}`);
    e.tipo = r.status === 403 || r.status === 401 ? 'permiso' : 'graph';
    throw e;
  }
  return (j.value || [])
    .filter((u) => u.accountEnabled !== false)
    .map((u) => ({
      oid: u.id, email: String(u.mail || u.userPrincipalName || '').trim().toLowerCase(),
      nombre: u.displayName || '', cargo: u.jobTitle || '', departamento: u.department || '',
    }))
    .filter((u) => u.email);
}

/** Prueba de configuración (§8): token de credenciales de cliente con el mismo secreto. */
export async function probarConfiguracion() {
  const c = cfg();
  if (!c.tenant || !c.clientId || !c.clientSecret) {
    return { ok: false, mensaje: 'Faltan datos: cargá inquilino, aplicación y secreto antes de probar.' };
  }
  try {
    const r = await fetch(TOKEN(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: c.clientId, client_secret: c.clientSecret, grant_type: 'client_credentials',
        scope: 'https://graph.microsoft.com/.default',
      }).toString(),
    });
    const j = await r.json().catch(() => ({}));
    if (r.ok) return { ok: true, mensaje: 'La configuración es correcta: Microsoft aceptó la aplicación y el secreto.' };
    const desc = String(j.error_description || j.error || '');
    const cod = (desc.match(/AADSTS\d+/) || [])[0] || '';
    const CONOCIDOS = {
      AADSTS7000215: 'El secreto no es válido. Lo más probable es que se haya copiado el "Id. de secreto" en lugar del "Valor". El Valor se muestra una sola vez: si ya cerraste esa pantalla, hay que crear uno nuevo.',
      AADSTS7000222: 'El secreto venció. Creá uno nuevo en Entra y cargá el Valor acá.',
      AADSTS700016: 'No existe una aplicación con ese Id. en este inquilino. Revisá el Id. de aplicación.',
      AADSTS90002: 'No existe ese inquilino. Revisá el Id. de inquilino.',
    };
    console.error('[ENTRA] Prueba de configuración falló:', desc);
    return { ok: false, codigo: cod, mensaje: CONOCIDOS[cod] || 'Microsoft rechazó la configuración. El detalle quedó en el log del servidor.' };
  } catch (e) {
    console.error('[ENTRA] No se pudo contactar a Microsoft:', e.message);
    return { ok: false, mensaje: 'No se pudo contactar a Microsoft desde el servidor. Revisá la salida a internet.' };
  }
}
