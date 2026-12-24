/**
 * /api/exclusiones (solo superadmin): carga, descarga e historial de la planilla de exclusiones.
 * El archivo viaja como cuerpo binario y su nombre en la cabecera X-Archivo.
 */
import express, { Router } from 'express';
import { auditar } from '../db.js';
import { requireAuth, requireSuperadmin } from '../middleware/auth.js';
import { PlanillaInvalida, cargarPlanilla, listarPlanillas, planillaActiva, planillaPorId, sinAplicar, usarPlanilla } from '../services/exclusiones.js';

const MAX = '5mb';
const nombreArchivo = (v) => {
  let n = String(v || '');
  try { n = decodeURIComponent(n); } catch { /* queda como vino */ }
  return n.split(/[\\/]/).pop().replace(/[\u0000-\u001f"<>|:*?]/g, '').trim().slice(0, 150) || 'Filtro de CP.xlsx';
};

/** @param {() => void} alCambiar se llama cuando cambia la planilla en uso (recalcula el control) */
export default function rutasExclusiones(alCambiar) {
  const router = Router();
  router.use('/exclusiones', requireAuth, requireSuperadmin);

  router.get('/exclusiones', async (req, res) => {
    const activa = planillaActiva();
    res.set('Cache-Control', 'no-store').json({ cargas: listarPlanillas(), sinAplicar: activa ? await sinAplicar(activa.contenido) : [] });
  });

  router.post('/exclusiones', express.raw({ type: 'application/octet-stream', limit: MAX }), async (req, res) => {
    if (!Buffer.isBuffer(req.body) || !req.body.length) return res.status(400).json({ error: 'No llegó ningún archivo.' });
    try {
      const r = await cargarPlanilla({ contenido: req.body, archivo: nombreArchivo(req.get('X-Archivo')), usuario: req.user.email, origen: 'pantalla' });
      auditar(req.user.email, 'exclusiones_carga', r);
      alCambiar();
      res.status(201).json(r);
    } catch (e) {
      if (e instanceof PlanillaInvalida) return res.status(400).json({ error: e.message });
      throw e;
    }
  });

  router.post('/exclusiones/:id/usar', (req, res) => {
    const id = Number(req.params.id);
    if (!usarPlanilla(id)) return res.status(404).json({ error: 'Esa carga no existe.' });
    auditar(req.user.email, 'exclusiones_usar', { id });
    alCambiar();
    res.json({ ok: true });
  });

  router.get('/exclusiones/:id/archivo', (req, res) => {
    const p = planillaPorId(Number(req.params.id));
    if (!p) return res.status(404).json({ error: 'Esa carga no existe.' });
    res.set({ 'Cache-Control': 'no-store', 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    res.attachment(p.archivo).send(p.contenido);
  });

  return router;
}
