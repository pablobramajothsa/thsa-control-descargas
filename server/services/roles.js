/**
 * Roles de Control de Descargas (el estándar SSO THSA deja el catálogo de roles a cada app).
 *
 *  - superadmin : departamentos de Tecnología y Sistemas (configurable), grupos de Azure que se indiquen por su Id. de
 *                 objeto (SUPERADMIN_GRUPOS) o listados en ADMIN_EMAILS. Acceso completo:
 *                 además del control, fuentes de datos, exclusiones, usuarios y configuración de Microsoft.
 *  - usuario    : consulta el control, las vistas y las fichas, exporta y pide un recálculo. No accede a las
 *                 parametrizaciones técnicas; la API tampoco se las manda (server.js, resumenEstado).
 *
 * DIF con el estándar SSO THSA (§10: "sin alta automática"), por decisión de Tecnología para esta app:
 * el alta automática está ENCENDIDA por defecto. Cualquier persona con cuenta de los dominios
 * de la empresa (DOMINIOS_ACCESO, tomashnos.com.ar; los invitados externos no) que entra con Microsoft queda como usuario, y como superadmin si es de
 * Sistemas o Tecnología. Se apaga desde Sistema → Microsoft (SSO) o con ALTA_AUTOMATICA=0, y ahí vuelve a regir el
 * estándar: un superadmin da de alta a cada persona buscándola en el directorio.
 */
import { getConfig } from '../db.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export const ROLES = ['superadmin', 'usuario'];

export function departamentosAdmin() {
  const v = getConfig('admin_departamentos') || process.env.ADMIN_DEPARTAMENTOS || 'Sistemas, Tecnología';
  return v.split(',').map((x) => x.trim()).filter(Boolean);
}

export function altaAutomatica() {
  const v = getConfig('alta_automatica') || (process.env.ALTA_AUTOMATICA || '1').trim();
  return v === '1';
}

const lista = (v) => String(v || '').split(/[\s,;]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);

/** Dominios de correo cuyas personas entran sin alta previa. */
export function dominiosAcceso() {
  return lista(getConfig('dominios_acceso') || process.env.DOMINIOS_ACCESO || 'tomashnos.com.ar').map((d) => d.replace(/^@/, ''));
}

/** Grupos de Azure (Id. de objeto) cuyos miembros son superadmin. Vacío = solo por departamento. */
export function gruposSuperadmin() {
  return lista(getConfig('superadmin_grupos') || process.env.SUPERADMIN_GRUPOS);
}

/**
 * ¿La cuenta de Microsoft es de una persona de la empresa? Un invitado externo nunca, tenga el correo que tenga. Si Graph
 * no informó el tipo de cuenta, solo vale el nombre de inicio de sesión: el correo del token puede ser el de un invitado.
 */
export function esDeLaEmpresa(ident, perfil) {
  if (perfil.tipo && perfil.tipo !== 'Member') return false;
  const correos = perfil.tipo ? [ident.usuario, ident.email, perfil.usuario, perfil.mail] : [ident.usuario];
  const dominios = dominiosAcceso();
  return correos.some((c) => dominios.includes(String(c || '').toLowerCase().split('@')[1]));
}

export function rolSugerido(departamento, email, grupos = []) {
  const suyos = grupos.map((g) => String(g).toLowerCase());
  if (gruposSuperadmin().some((g) => suyos.includes(g))) return 'superadmin';
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map(norm).filter(Boolean);
  if (admins.includes(norm(email))) return 'superadmin';
  const d = norm(departamento);
  if (!d) return 'usuario';
  return departamentosAdmin().map(norm).some((x) => d === x || d.includes(x)) ? 'superadmin' : 'usuario';
}
