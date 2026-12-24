/**
 * Servidor del Control de Descargas: recalcula el control cada N minutos leyendo Oracle (ALG) y MySQL (logística) y sirve la app y la API.
 * Ingreso con Microsoft o con contraseña según el estándar SSO THSA (mismo esquema que ALG CORE).
 *
 *   GET  /api/salud              sin sesión: para el monitoreo y el instalador
 *   POST /api/auth/login         ingreso con contraseña           (routes/auth.js)
 *   GET  /api/auth/entra/*       ingreso con Microsoft            (routes/auth.js)
 *   GET  /api/estado             parámetros, avisos y hora del último cálculo; fuentes y bases, solo superadmin
 *   GET  /api/registros          estado de cada CP/CTG (la app filtra y agrega del lado del navegador)
 *   GET  /api/ficha/:id          filas de cada fuente para una CP/CTG
 *   POST /api/recalcular         fuerza un recálculo
 *   /api/usuarios, /api/admin/*  solo superadmin                  (routes/admin.js)
 *   /api/exclusiones             planilla de exclusiones, solo superadmin (routes/exclusiones.js)
 */
import { config } from './lib/config.js'; // primero: carga server/.env antes que el resto lea process.env
import './log.js';
import express from 'express';
import helmet from 'helmet';
import { getDb } from './db.js';
import { requireAuth } from './middleware/auth.js';
import authRoutes from './routes/auth.js';
import adminRoutes from './routes/admin.js';
import rutasExclusiones from './routes/exclusiones.js';
import { planillaActiva } from './services/exclusiones.js';
import { cfg as entraCfg } from './services/entraId.js';
import { calcularControl, fichaDe } from './lib/control.js';
import { infoBases } from './lib/bases.js';
import { gzipSync } from 'node:zlib';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const VERSION = '0.5.2';
const MIN_ENTRE_RECALCULOS_MS = 2 * 60 * 1000;

let resultado = null;      // último cálculo completo
let registrosGz = null;    // /api/registros ya serializado y comprimido
let calculando = null;     // promesa del cálculo en curso
let ultimoError = null;      // { texto, publico }: publico es lo que ve el perfil usuario
let ultimoFin = 0;

async function recalcular() {
  if (calculando) return calculando;
  calculando = (async () => {
    console.log('Recalculando control…');
    try {
      const r = await calcularControl({ ...config, planillaExclusiones: planillaActiva() });
      // Si una base no respondió, se conserva el cálculo anterior completo en lugar de mostrar el control a medias.
      const fallidas = Object.entries(r.fuentes).filter(([, f]) => f.error).map(([n]) => n);
      if (fallidas.length && resultado && !Object.values(resultado.fuentes).some((f) => f.error)) {
        const texto = `No se pudo leer ${fallidas.join(', ')}. Se siguen mostrando los datos del cálculo anterior.`;
        ultimoError = { texto, publico: texto };
        console.warn(texto, r.avisos.join(' | '));
        return;
      }
      resultado = r;
      registrosGz = gzipSync(JSON.stringify({ generado: r.generado, registros: r.registros }));
      ultimoError = null;
      console.log(`Listo: ${r.registros.length} CP/CTG en ${(r.duracionMs / 1000).toFixed(1)} s.`, r.avisos.length ? `Avisos: ${r.avisos.join(' | ')}` : '');
    } catch (e) {
      ultimoError = { texto: e.message, publico: 'Hubo un problema al calcular. Avisale a Tecnología.' };
      console.error('Error al recalcular:', e);
    } finally {
      calculando = null;
      ultimoFin = Date.now();
    }
  })();
  return calculando;
}

/** Recalcula con lo que acaba de cambiar: si hay un cálculo en curso (que arrancó antes del cambio), lo hace al terminar. */
function recalcularConCambios() {
  if (calculando) calculando.then(recalcular); else recalcular();
}

/** Estado para la app. Fuentes, bases, exclusiones y detalles de error son parametrización técnica: solo van a superadmin. */
function resumenEstado(user) {
  const completo = user.rol === 'superadmin';
  const comun = {
    version: VERSION,
    listo: !!resultado,
    calculando: !!calculando,
    error: (completo ? ultimoError?.texto : ultimoError?.publico) ?? null,
    generado: resultado?.generado ?? null,
    minutosRecalculo: config.minutosRecalculo,
    parametros: resultado?.parametros ?? null,
    avisos: (completo ? resultado?.avisos : resultado?.avisosUsuario) ?? [],
  };
  if (!completo) return comun;
  return {
    ...comun,
    duracionMs: resultado?.duracionMs ?? null,
    fuentes: resultado?.fuentes ?? null,
    exclusiones: resultado?.exclusiones ?? null,
    bases: infoBases(config),
  };
}

// Un error que cierra el proceso tiene que quedar en el registro: como tarea programada no hay consola.
process.on('uncaughtExceptionMonitor', (e) => {
  const log = (process.env.LOG_FILE || '').trim();
  if (log) try { appendFileSync(log, `${new Date().toISOString()} ERROR El servidor se cerró: ${e.stack || e}\n`); } catch { /* queda en la consola */ }
});
getDb(); // crea la base y las tablas antes de atender
const app = express();
app.disable('x-powered-by');
// Detrás de IIS (ARR) la IP real y el protocolo llegan en X-Forwarded-*.
app.set('trust proxy', config.trustProxy);

const publicaHttps = /^https:/i.test(entraCfg().baseUrl || '');
app.use(helmet({
  contentSecurityPolicy: {
    useDefaults: false,
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"], // anchos de barras y columnas en atributos style
      imgSrc: ["'self'", 'data:'],
      fontSrc: ["'self'"],
      connectSrc: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
      baseUri: ["'self'"],
      objectSrc: ["'none'"],
      ...(publicaHttps ? { upgradeInsecureRequests: [] } : {}),
    },
  },
  hsts: publicaHttps ? { maxAge: 31536000 } : false,
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'same-origin' },
}));
app.use(express.json({ limit: '100kb' }));

// Sin datos de negocio: solo si el servidor está vivo y si pudo leer las fuentes (lo usa el instalador).
app.get('/api/salud', (req, res) => res.json({
  ok: true, version: VERSION, listo: !!resultado, calculando: !!calculando,
  fuentesConError: resultado ? Object.values(resultado.fuentes || {}).filter((f) => f.error).length : null,
  exclusionesLeidas: resultado ? (resultado.exclusiones?.total ?? 0) > 0 : null,
}));
app.use('/api/auth', authRoutes);
app.use('/api', adminRoutes);
app.use('/api', rutasExclusiones(recalcularConCambios));

app.get('/api/estado', requireAuth, (req, res) => res.set('Cache-Control', 'no-store').json(resumenEstado(req.user)));

app.get('/api/registros', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!registrosGz) return res.status(503).json({ error: 'El primer cálculo todavía no terminó. Probá de nuevo en un minuto.' });
  if (req.acceptsEncodings('gzip')) {
    res.set({ 'Content-Type': 'application/json; charset=utf-8', 'Content-Encoding': 'gzip', Vary: 'Accept-Encoding' });
    return res.end(registrosGz);
  }
  res.json({ generado: resultado.generado, registros: resultado.registros });
});

app.get('/api/ficha/:id', requireAuth, (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!resultado) return res.status(503).json({ error: 'El primer cálculo todavía no terminó.' });
  const ficha = fichaDe(resultado, String(req.params.id));
  if (!ficha) return res.status(404).json({ error: `No se encontró la CP/CTG ${req.params.id} en el período.` });
  res.json(ficha);
});

app.post('/api/recalcular', requireAuth, (req, res) => {
  // Cualquier usuario puede pedirlo; el candado evita cálculos en paralelo y el mínimo, que se repitan sin sentido.
  const espera = ultimoFin + MIN_ENTRE_RECALCULOS_MS - Date.now();
  if (!calculando && espera > 0 && req.user.rol !== 'superadmin') {
    return res.status(429).json({ error: `Se recalculó hace instantes. Probá de nuevo en ${Math.ceil(espera / 1000)} s.` });
  }
  console.log(`Recálculo pedido por ${req.user.email}`);
  recalcular();
  res.status(202).json(resumenEstado(req.user));
});

app.use('/api', (req, res) => res.status(404).json({ error: 'Ruta inexistente' }));

// App web. /login es la misma página: la usa la vuelta de Microsoft (#token=… o #error=…).
const indice = join(config.rutaApp, 'index.html');
app.use(express.static(config.rutaApp, { index: 'index.html', setHeaders: (res) => res.set('Cache-Control', 'no-cache') }));
app.get('/login', (req, res) => res.set('Cache-Control', 'no-cache').sendFile(indice));

app.use((err, req, res, next) => { // eslint-disable-line no-unused-vars
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'El cuerpo del pedido no es JSON válido.' });
  if (err?.type === 'entity.too.large') return res.status(413).json({ error: 'El archivo es demasiado grande (máximo 5 MB).' });
  console.error('Error atendiendo', req.method, req.originalUrl, err);
  res.status(500).json({ error: 'Error interno' });
});

app.listen(config.puerto, config.host, () => {
  console.log(`Control de Descargas ${VERSION} en http://${config.host}:${config.puerto}  (recalcula cada ${config.minutosRecalculo} min)`);
  recalcular();
  setInterval(recalcular, config.minutosRecalculo * 60000);
});
