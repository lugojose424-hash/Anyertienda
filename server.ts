import express from 'express';
import { createServer as createViteServer } from 'vite';
import admin from 'firebase-admin';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';

dotenv.config();

let firebaseConfig: any = {};
try {
  const configPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
  if (fs.existsSync(configPath)) {
    firebaseConfig = JSON.parse(fs.readFileSync(configPath, 'utf8'));
  }
} catch (e) {
  console.warn('Could not read firebase-applet-config.json:', e);
}

const projectId = process.env.FIREBASE_PROJECT_ID || firebaseConfig.projectId || 'tough-plexus-8ct7q';

if (!(admin as any).apps?.length) {
  try {
    admin.initializeApp({
      projectId,
    });
  } catch (e) {
    console.warn('Firebase Admin initialization warning:', e);
  }
}

async function startServer() {
  const app = express();
  app.use(express.json());

  // Rate limiter store: max 20 requests per minute per user/IP
  const rateLimitMap = new Map<string, { count: number; resetTime: number }>();
  function rateLimiter(req: express.Request, res: express.Response, next: express.NextFunction) {
    const key = req.headers['authorization'] || req.ip || 'anonymous';
    const now = Date.now();
    let record = rateLimitMap.get(key);
    if (!record || now > record.resetTime) {
      record = { count: 1, resetTime: now + 60000 };
      rateLimitMap.set(key, record);
    } else {
      record.count++;
      if (record.count > 20) {
        return res.status(429).json({ error: 'Límite de peticiones excedido. Intente más tarde.' });
      }
    }
    next();
  }

  // Auth middleware to verify Firebase ID token
  async function requireAuth(req: express.Request, res: express.Response, next: express.NextFunction) {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'No autorizado (Falta token de sesión)' });
    }
    const token = authHeader.split('Bearer ')[1];
    try {
      const decodedToken = await (admin as any).auth().verifyIdToken(token);
      (req as any).user = decodedToken;
      next();
    } catch (err) {
      return res.status(403).json({ error: 'Token de sesión inválido o expirado' });
    }
  }

  // Server-side endpoint for fetching BCV exchange rate securely
  app.get('/api/bcv-rate', rateLimiter, requireAuth, async (req, res) => {
    try {
      const todayIso = new Date().toISOString().split('T')[0];
      const providers = [
        {
          name: 'DolarAPI Oficial',
          url: 'https://ve.dolarapi.com/v1/dolares/oficial',
          parse: (data: any) => ({
            rate: Number(data?.promedio || data?.precio || data?.price),
            fecha: data?.fechaActualizacion ? String(data.fechaActualizacion).split('T')[0] : todayIso
          })
        },
        {
          name: 'DolarVZLA BCV',
          url: 'https://rates.dolarvzla.com/bcv/current.json',
          parse: (data: any) => {
            const cur = data?.current;
            const prev = data?.previous;
            const chosen = (cur?.date && cur.date > todayIso && prev?.usd > 0) ? prev : cur;
            return {
              rate: Number(chosen?.usd),
              fecha: chosen?.date ? String(chosen.date).split('T')[0] : todayIso
            };
          }
        }
      ];

      for (const provider of providers) {
        try {
          const resp = await fetch(provider.url, { headers: { 'User-Agent': 'AnyerStore-Server/1.0' } });
          if (resp.ok) {
            const json = await resp.json();
            const parsed = provider.parse(json);
            if (Number.isFinite(parsed.rate) && parsed.rate > 0) {
              return res.json({
                rate: parsed.rate,
                date: parsed.fecha,
                source: provider.name
              });
            }
          }
        } catch (e) {
          console.warn(`Provider ${provider.name} failed server-side:`, e);
        }
      }

      return res.status(502).json({ error: 'No se pudo obtener la tasa de ningún proveedor externo' });
    } catch (error) {
      console.error('Error in /api/bcv-rate:', error);
      return res.status(500).json({ error: 'Error interno al consultar tasa BCV' });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static('dist'));
  }

  const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server running on port ${PORT}`);
  });
}

startServer();
