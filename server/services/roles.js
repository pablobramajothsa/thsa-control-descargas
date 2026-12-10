/**
 * Roles de Control de Descargas (el estándar SSO THSA deja el catálogo de roles a cada app).
 *
 *  - admin   : departamentos de Sistemas y Tecnología (configurable) o listados en ADMIN_EMAILS.
 *              Administran usuarios y la configuración de Microsoft, y pueden forzar un recálculo.
 *  - usuario : consultan el control, las vistas, las fichas y exportan.
 *
 * DIF con el estándar SSO THSA (§10: "sin alta automática"), por decisión de Tecnología para esta app:
 * el alta automática está ENCENDIDA por defecto. Cualquier persona de Tomás Hnos. (cuenta "Member" del
 * inquilino; los invitados externos no) que entra con Microsoft queda como usuario, y como admin si es de
 * Sistemas o Tecnología. Se apaga desde Sistema → Microsoft (SSO) o con ALTA_AUTOMATICA=0, y ahí vuelve a regir el
 * estándar: un administrador da de alta a cada persona buscándola en el directorio.
 */
import { getConfig } from '../db.js';

const norm = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').trim().toLowerCase();

export function departamentosAdmin() {
  const v = getConfig('admin_departamentos') || process.env.ADMIN_DEPARTAMENTOS || 'Sistemas, Tecnología';
  return v.split(',').map((x) => x.trim()).filter(Boolean);
}

export function altaAutomatica() {
  const v = getConfig('alta_automatica') || (process.env.ALTA_AUTOMATICA || '1').trim();
  return v === '1';
}

export function rolSugerido(departamento, email) {
  const admins = (process.env.ADMIN_EMAILS || '').split(',').map(norm).filter(Boolean);
  if (admins.includes(norm(email))) return 'admin';
  const d = norm(departamento);
  if (!d) return 'usuario';
  return departamentosAdmin().map(norm).some((x) => d === x || d.includes(x)) ? 'admin' : 'usuario';
}
