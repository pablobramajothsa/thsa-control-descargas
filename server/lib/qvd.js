// Lector de archivos QVD de QlikView, sin dependencias.
//
// Formato: encabezado XML (QvdTableHeader) + tablas de símbolos por campo + filas empaquetadas en bits.
// Lee solo los campos pedidos y permite filtrar filas mientras decodifica, para no cargar en memoria
// tablas de cientos de MB enteras.

import { readFile, open } from 'node:fs/promises';

const FIN_ENCABEZADO = '</QvdTableHeader>';

function etiqueta(xml, nombre) {
  const m = xml.match(new RegExp(`<${nombre}>([\\s\\S]*?)</${nombre}>`));
  return m ? m[1] : null;
}

function decodificarXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&');
}

function parsearEncabezado(xml) {
  const campos = [];
  const re = /<QvdFieldHeader>([\s\S]*?)<\/QvdFieldHeader>/g;
  let m;
  while ((m = re.exec(xml))) {
    const f = m[1];
    campos.push({
      nombre: decodificarXml(etiqueta(f, 'FieldName')),
      bitOffset: Number(etiqueta(f, 'BitOffset')),
      bitWidth: Number(etiqueta(f, 'BitWidth')),
      bias: Number(etiqueta(f, 'Bias')),
      simbolos: Number(etiqueta(f, 'NoOfSymbols')),
      offset: Number(etiqueta(f, 'Offset')),
      largo: Number(etiqueta(f, 'Length')),
    });
  }
  // Los datos de tabla (Offset/Length de filas) están después de </Fields>.
  const resto = xml.slice(xml.indexOf('</Fields>'));
  return {
    tabla: etiqueta(xml, 'TableName'),
    creado: etiqueta(xml, 'CreateUtcTime'),
    campos,
    bytesPorFila: Number(etiqueta(resto, 'RecordByteSize')),
    filas: Number(etiqueta(resto, 'NoOfRecords')),
    offsetFilas: Number(etiqueta(resto, 'Offset')),
    largoFilas: Number(etiqueta(resto, 'Length')),
  };
}

function inicioDatos(buf) {
  const fin = buf.indexOf(FIN_ENCABEZADO, 0, 'utf8');
  if (fin < 0) throw new Error('No es un QVD válido (falta QvdTableHeader)');
  let i = fin + FIN_ENCABEZADO.length;
  while (i < buf.length && (buf[i] === 0x0d || buf[i] === 0x0a || buf[i] === 0x00)) i++;
  return { xml: buf.toString('utf8', 0, fin + FIN_ENCABEZADO.length), datos: i };
}

/** Lee solo el encabezado (rápido, sin bajar el archivo entero). */
export async function leerEncabezadoQvd(ruta) {
  const fh = await open(ruta, 'r');
  try {
    let tam = 256 * 1024;
    for (;;) {
      const buf = Buffer.alloc(tam);
      const { bytesRead } = await fh.read(buf, 0, tam, 0);
      const b = buf.subarray(0, bytesRead);
      if (b.indexOf(FIN_ENCABEZADO, 0, 'utf8') >= 0 || bytesRead < tam) {
        return parsearEncabezado(inicioDatos(b).xml);
      }
      tam *= 4;
    }
  } finally {
    await fh.close();
  }
}

function leerSimbolos(buf, desde, campo) {
  const vals = new Array(campo.simbolos);
  let p = desde + campo.offset;
  for (let k = 0; k < campo.simbolos; k++) {
    const tipo = buf[p++];
    switch (tipo) {
      case 1: vals[k] = buf.readInt32LE(p); p += 4; break;
      case 2: vals[k] = buf.readDoubleLE(p); p += 8; break;
      case 4: { const e = buf.indexOf(0, p); vals[k] = buf.toString('utf8', p, e); p = e + 1; break; }
      case 5: { const n = buf.readInt32LE(p); p += 4; const e = buf.indexOf(0, p); p = e + 1; vals[k] = n; break; }
      case 6: { const n = buf.readDoubleLE(p); p += 8; const e = buf.indexOf(0, p); p = e + 1; vals[k] = n; break; }
      default: throw new Error(`Tipo de símbolo desconocido ${tipo} en campo ${campo.nombre}`);
    }
  }
  return vals;
}

/**
 * Lee un QVD y devuelve { encabezado, filas } donde cada fila es un objeto con los campos pedidos.
 * - campos: lista de nombres a leer (por defecto todos). Los que no existan en el QVD vuelven como null.
 * - filtro(fila): si devuelve false la fila se descarta.
 * Valores duales (número + texto, típicos de fechas) se devuelven como número; las fechas quedan como
 * número de serie de QlikView (días desde 1899-12-30).
 */
export async function leerQvd(ruta, { campos = null, filtro = null } = {}) {
  const buf = await readFile(ruta);
  const { xml, datos } = inicioDatos(buf);
  const enc = parsearEncabezado(xml);
  const porNombre = new Map(enc.campos.map((c) => [c.nombre, c]));
  const pedidos = (campos ?? enc.campos.map((c) => c.nombre)).map((n) => ({ n, c: porNombre.get(n) }));

  const activos = pedidos.filter((x) => x.c).map((x) => ({
    nombre: x.n,
    ...x.c,
    vals: leerSimbolos(buf, datos, x.c),
  }));
  const faltantes = pedidos.filter((x) => !x.c).map((x) => x.n);

  const filas = [];
  const base = datos + enc.offsetFilas;
  const bpf = enc.bytesPorFila;
  for (let r = 0; r < enc.filas; r++) {
    const o = base + r * bpf;
    const fila = {};
    for (const c of activos) {
      let idx = 0;
      if (c.bitWidth > 0) {
        // bits empaquetados little-endian dentro de la fila
        let bit = c.bitOffset;
        let falta = c.bitWidth;
        let desplaz = 0;
        while (falta > 0) {
          const byte = buf[o + (bit >> 3)];
          const enByte = bit & 7;
          const toma = Math.min(8 - enByte, falta);
          const parte = (byte >> enByte) & ((1 << toma) - 1);
          idx += parte * 2 ** desplaz;
          desplaz += toma; bit += toma; falta -= toma;
        }
      }
      idx += c.bias;
      fila[c.nombre] = idx < 0 || idx >= c.vals.length ? null : c.vals[idx];
    }
    for (const n of faltantes) fila[n] = null;
    if (!filtro || filtro(fila)) filas.push(fila);
  }
  return { encabezado: enc, filas, faltantes };
}
