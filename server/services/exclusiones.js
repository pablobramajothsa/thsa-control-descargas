/**
 * Planilla de exclusiones cargada en la app (reemplaza a "Filtro de CP.xlsx" de la carpeta de red).
 *
 * Se guarda el archivo original de cada carga: el control usa la que está activa, y se puede descargar para corregirla
 * o volver a una anterior. Mientras no haya ninguna cargada, el control lee la de RUTA_EXCLUSIONES.
 */
import { getDb } from '../db.js';
import { leerHojaXlsx } from '../lib/xlsx.js';
import { HOJA_EXCLUSIONES, interpretarExclusiones } from '../lib/control.js';

const COLS = 'id, fecha, usuario, origen, archivo, total, aplicables, sin_aplicar, activa, LENGTH(contenido) AS bytes';

/** Error que se le puede mostrar tal cual a quien cargó el archivo. */
export class PlanillaInvalida extends Error {}

/** La planilla en uso, con su contenido, o null si no se cargó ninguna. */
export function planillaActiva() {
  return getDb().prepare(`SELECT ${COLS}, contenido FROM planillas_exclusiones WHERE activa = 1`).get() ?? null;
}

export function listarPlanillas() {
  return getDb().prepare(`SELECT ${COLS} FROM planillas_exclusiones ORDER BY id DESC`).all();
}

export function planillaPorId(id) {
  return getDb().prepare(`SELECT ${COLS}, contenido FROM planillas_exclusiones WHERE id = ?`).get(id) ?? null;
}

async function interpretar(contenido) {
  let filas;
  try {
    filas = await leerHojaXlsx(contenido, HOJA_EXCLUSIONES);
  } catch (e) {
    throw new PlanillaInvalida(`No se pudo leer el archivo: tiene que ser un Excel .xlsx (${e.message}).`);
  }
  const titulo = (i) => String(filas[0]?.[i] ?? '').trim().toUpperCase();
  if (titulo(0) !== 'CP' || titulo(1) !== 'BASE') {
    throw new PlanillaInvalida('La primera fila tiene que tener los títulos CP, Base y Observaciones, en ese orden.');
  }
  const x = interpretarExclusiones(filas);
  if (!x.aplicables) throw new PlanillaInvalida('La planilla no tiene ninguna fila que se pueda aplicar.');
  return x;
}

/** Filas de la planilla en uso que no se aplican, con su número de fila en Excel. */
export async function sinAplicar(contenido) {
  return (await interpretar(contenido)).descartadas;
}

/** Guarda una planilla y la deja en uso. Devuelve cuántas exclusiones se agregan y se quitan respecto de la anterior. */
export async function cargarPlanilla({ contenido, archivo, usuario, origen }) {
  const nueva = await interpretar(contenido);
  const anterior = planillaActiva();
  if (anterior && Buffer.compare(anterior.contenido, contenido) === 0) {
    throw new PlanillaInvalida('Es la misma planilla que ya está en uso: no hay cambios para cargar.');
  }
  const previas = anterior ? (await interpretar(anterior.contenido)).claves : new Set();
  const db = getDb();
  const id = db.transaction(() => {
    db.prepare('UPDATE planillas_exclusiones SET activa = 0 WHERE activa = 1').run();
    return db.prepare(`INSERT INTO planillas_exclusiones (usuario, origen, archivo, contenido, total, aplicables, sin_aplicar, activa)
      VALUES (?, ?, ?, ?, ?, ?, ?, 1)`)
      .run(usuario || null, origen, archivo, contenido, nueva.total, nueva.aplicables, nueva.descartadas.length).lastInsertRowid;
  })();
  return {
    id: Number(id), archivo, total: nueva.total, aplicables: nueva.aplicables, sin_aplicar: nueva.descartadas.length,
    agregadas: [...nueva.claves].filter((c) => !previas.has(c)).length,
    quitadas: [...previas].filter((c) => !nueva.claves.has(c)).length,
  };
}

/** Vuelve a poner en uso una carga anterior. Devuelve false si no existe. */
export function usarPlanilla(id) {
  const db = getDb();
  return db.transaction(() => {
    if (!db.prepare('SELECT 1 FROM planillas_exclusiones WHERE id = ?').get(id)) return false;
    db.prepare('UPDATE planillas_exclusiones SET activa = 0 WHERE activa = 1').run();
    db.prepare('UPDATE planillas_exclusiones SET activa = 1 WHERE id = ?').run(id);
    return true;
  })();
}
