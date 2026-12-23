// Lector mínimo de .xlsx (sin dependencias): devuelve las filas de una hoja como arrays de texto.
// Alcanza para planillas simples como "Filtro de CP.xlsx".

import { readFile } from 'node:fs/promises';
import { inflateRawSync } from 'node:zlib';

const MAX_DESCOMPRIMIDO = 100 * 1024 * 1024; // un archivo cargado por un usuario no puede agotar la memoria

function entradasZip(buf) {
  // Fin del directorio central (EOCD)
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no es un archivo xlsx válido');
  const total = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const entradas = new Map();
  for (let k = 0; k < total; k++) {
    const metodo = buf.readUInt16LE(p + 10);
    const comprimido = buf.readUInt32LE(p + 20);
    const lNombre = buf.readUInt16LE(p + 28);
    const lExtra = buf.readUInt16LE(p + 30);
    const lComent = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const nombre = buf.toString('utf8', p + 46, p + 46 + lNombre);
    entradas.set(nombre, { metodo, comprimido, local });
    p += 46 + lNombre + lExtra + lComent;
  }
  return (nombre) => {
    const e = entradas.get(nombre);
    if (!e) return null;
    const ini = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
    const datos = buf.subarray(ini, ini + e.comprimido);
    return (e.metodo === 0 ? datos : inflateRawSync(datos, { maxOutputLength: MAX_DESCOMPRIMIDO })).toString('utf8');
  };
}

const ent = (s) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');

function colIndex(ref) {
  let n = 0;
  for (const ch of ref.replace(/\d+/g, '')) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}

/** Lee la hoja `hoja` (o la primera, si no está) de un xlsx, por ruta o contenido, y devuelve sus filas (arrays de strings). */
export async function leerHojaXlsx(origen, hoja) {
  const leer = entradasZip(Buffer.isBuffer(origen) ? origen : await readFile(origen));
  const compartidos = [];
  const ss = leer('xl/sharedStrings.xml');
  if (ss) {
    for (const m of ss.matchAll(/<si>([\s\S]*?)<\/si>/g)) {
      compartidos.push(ent([...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('')));
    }
  }
  const wb = leer('xl/workbook.xml');
  const rels = leer('xl/_rels/workbook.xml.rels');
  if (!wb || !rels) throw new Error('no es un libro de Excel');
  const hojas = [...wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)];
  const h = hojas.find((x) => ent(x[1]) === hoja) ?? hojas[0];
  const destino = rels.match(new RegExp(`Id="${h[2]}"[^>]*Target="([^"]+)"`))?.[1]
    ?? rels.match(new RegExp(`Target="([^"]+)"[^>]*Id="${h[2]}"`))?.[1];
  const xml = leer('xl/' + destino.replace(/^\/?xl\//, ''));
  const filas = [];
  for (const r of xml.matchAll(/<row[^>]*>([\s\S]*?)<\/row>/g)) {
    const fila = [];
    for (const c of r[1].matchAll(/<c r="([A-Z]+\d+)"([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = c[2];
      const cuerpo = c[3] ?? '';
      let v = cuerpo.match(/<v>([\s\S]*?)<\/v>/)?.[1];
      if (/t="s"/.test(attrs) && v != null) v = compartidos[Number(v)];
      else if (/t="inlineStr"/.test(attrs)) v = [...cuerpo.matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join('');
      fila[colIndex(c[1])] = v == null ? '' : ent(String(v));
    }
    const valores = Array.from(fila, (x) => x ?? '');
    valores.fila = Number(r[0].match(/^<row[^>]*? r="(\d+)"/)?.[1]) || undefined; // número de fila en Excel
    filas.push(valores);
  }
  return filas;
}
