/**
 * Con LOG_FILE definido (por ejemplo logs/servidor.log), todo lo que el servidor escribe en consola
 * también queda en ese archivo. Hace falta cuando corre como tarea programada, sin consola.
 */
import fs from 'fs';
import path from 'path';

const destino = (process.env.LOG_FILE || '').trim();
if (destino) {
  fs.mkdirSync(path.dirname(path.resolve(destino)), { recursive: true });
  const salida = fs.createWriteStream(destino, { flags: 'a' });
  for (const nivel of ['log', 'info', 'warn', 'error']) {
    const original = console[nivel].bind(console);
    console[nivel] = (...args) => {
      const texto = args.map((a) => (a instanceof Error ? a.stack : typeof a === 'string' ? a : JSON.stringify(a))).join(' ');
      salida.write(`${new Date().toISOString()} ${nivel.toUpperCase().padEnd(5)} ${texto}\n`);
      original(...args);
    };
  }
}
