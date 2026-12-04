// Servidor del Control de Descargas: recalcula el control cada N minutos leyendo los QVD y sirve la app y la API.
//
//   GET  /api/estado            parámetros, fuentes, avisos y hora del último cálculo
//   GET  /api/registros         estado de cada CP/CTG (la app filtra y agrega del lado del navegador)
//   GET  /api/ficha/:id         filas de cada fuente para una CP/CTG
//   POST /api/recalcular        fuerza un recálculo

import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { join, normalize, extname } from 'node:path';
import { config } from './lib/config.js';
import { calcularControl, fichaDe } from './lib/control.js';

let resultado = null;      // último cálculo completo
let registrosGz = null;    // /api/registros ya serializado y comprimido
let calculando = null;     // promesa del cálculo en curso
let ultimoError = null;

const log = (...a) => console.log(new Date().toISOString(), ...a);

async function recalcular() {
  if (calculando) return calculando;
  calculando = (async () => {
    log('Recalculando control…');
    try {
      const r = await calcularControl(config);
      resultado = r;
      registrosGz = gzipSync(JSON.stringify({ generado: r.generado, registros: r.registros }));
      ultimoError = null;
      log(`Listo: ${r.registros.length} CP/CTG en ${(r.duracionMs / 1000).toFixed(1)} s.`, r.avisos.length ? `Avisos: ${r.avisos.join(' | ')}` : '');
    } catch (e) {
      ultimoError = e.message;
      log('Error al recalcular:', e);
    } finally {
      calculando = null;
    }
  })();
  return calculando;
}

const TIPOS = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.ttf': 'font/ttf', '.json': 'application/json; charset=utf-8', '.ico': 'image/x-icon' };

const CABECERAS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data:",
};

function enviarJson(res, req, codigo, obj) {
  const cuerpo = Buffer.from(JSON.stringify(obj));
  const gz = /\bgzip\b/.test(req.headers['accept-encoding'] ?? '') && cuerpo.length > 2048;
  res.writeHead(codigo, { ...CABECERAS, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...(gz ? { 'Content-Encoding': 'gzip' } : {}) });
  res.end(gz ? gzipSync(cuerpo) : cuerpo);
}

function resumenEstado() {
  return {
    listo: !!resultado,
    calculando: !!calculando,
    error: ultimoError,
    generado: resultado?.generado ?? null,
    duracionMs: resultado?.duracionMs ?? null,
    minutosRecalculo: config.minutosRecalculo,
    parametros: resultado?.parametros ?? null,
    fuentes: resultado?.fuentes ?? null,
    avisos: resultado?.avisos ?? [],
    exclusiones: resultado?.exclusiones ?? null,
  };
}

async function servirEstatico(req, res, ruta) {
  const rel = ruta === '/' ? 'index.html' : decodeURIComponent(ruta.slice(1));
  const archivo = normalize(join(config.rutaApp, rel));
  if (!archivo.startsWith(normalize(config.rutaApp))) { res.writeHead(403); return res.end(); }
  try {
    const s = await stat(archivo);
    if (!s.isFile()) throw new Error('no es archivo');
    const cuerpo = await readFile(archivo);
    res.writeHead(200, { ...CABECERAS, 'Content-Type': TIPOS[extname(archivo).toLowerCase()] ?? 'application/octet-stream', 'Cache-Control': 'no-cache' });
    res.end(cuerpo);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('No encontrado');
  }
}

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  const ruta = url.pathname;
  try {
    if (ruta === '/api/estado' && req.method === 'GET') return enviarJson(res, req, 200, resumenEstado());

    if (ruta === '/api/registros' && req.method === 'GET') {
      if (!registrosGz) return enviarJson(res, req, 503, { error: 'El primer cálculo todavía no terminó. Probá de nuevo en un minuto.' });
      if (/\bgzip\b/.test(req.headers['accept-encoding'] ?? '')) {
        res.writeHead(200, { ...CABECERAS, 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', 'Cache-Control': 'no-store' });
        return res.end(registrosGz);
      }
      return enviarJson(res, req, 200, { generado: resultado.generado, registros: resultado.registros });
    }

    if (ruta.startsWith('/api/ficha/') && req.method === 'GET') {
      if (!resultado) return enviarJson(res, req, 503, { error: 'El primer cálculo todavía no terminó.' });
      const id = decodeURIComponent(ruta.slice('/api/ficha/'.length));
      const ficha = fichaDe(resultado, id);
      return ficha ? enviarJson(res, req, 200, ficha) : enviarJson(res, req, 404, { error: `No se encontró la CP/CTG ${id} en el período.` });
    }

    if (ruta === '/api/recalcular' && req.method === 'POST') {
      recalcular();
      return enviarJson(res, req, 202, resumenEstado());
    }

    if (ruta.startsWith('/api/')) return enviarJson(res, req, 404, { error: 'Ruta inexistente' });
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return servirEstatico(req, res, ruta);
  } catch (e) {
    log('Error atendiendo', ruta, e);
    return enviarJson(res, req, 500, { error: 'Error interno' });
  }
});

servidor.listen(config.puerto, config.host, () => {
  log(`Control de Descargas en http://${config.host}:${config.puerto}  (recalcula cada ${config.minutosRecalculo} min)`);
  recalcular();
  setInterval(recalcular, config.minutosRecalculo * 60000);
});
