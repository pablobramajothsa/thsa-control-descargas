/**
 * Carga una planilla de exclusiones en la app desde un archivo. La usa el instalador para la carga inicial: corre con la
 * cuenta de quien instala, que puede tener acceso a la carpeta de red aunque la cuenta del servicio no lo tenga.
 * Uso: npm run importar-exclusiones -- [--si-vacia] [ruta]     (sin ruta: RUTA_EXCLUSIONES)
 *   --si-vacia  no hace nada si ya hay una planilla cargada
 * Con el servidor en marcha, el control la toma en el próximo cálculo.
 */
import { readFile } from 'node:fs/promises';
import { config } from '../lib/config.js'; // carga server/.env
import { auditar } from '../db.js';
import { cargarPlanilla, planillaActiva } from '../services/exclusiones.js';

const args = process.argv.slice(2);
const ruta = args.find((a) => !a.startsWith('--')) || config.rutaExclusiones;
const usuario = process.env.USERNAME || 'consola';
const actual = planillaActiva();
if (actual && args.includes('--si-vacia')) {
  console.log(`Ya hay una planilla de exclusiones cargada (${actual.archivo}, ${actual.aplicables} filas aplicadas): se conserva.`);
} else {
  try {
    const r = await cargarPlanilla({ contenido: await readFile(ruta), archivo: ruta.split(/[\\/]/).pop(), usuario, origen: 'consola' });
    auditar(usuario, 'exclusiones_carga', r);
    console.log(`Planilla de exclusiones cargada: ${r.total} filas, ${r.aplicables} se aplican y ${r.sin_aplicar} no.`);
  } catch (e) {
    console.error(`No se cargó la planilla de exclusiones: ${e.message}`);
    process.exitCode = 2;
  }
}
