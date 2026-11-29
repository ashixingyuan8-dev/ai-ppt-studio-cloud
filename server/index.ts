import express from 'express';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { config } from './config.js';
import { attachUser, cleanupExpiredSessions } from './auth.js';
import { closeDb, getDb } from './db.js';
import { errorHandler, notFound, rateLimit } from './http.js';
import { authRouter } from './routes/auth.js';
import { projectsRouter } from './routes/projects.js';
import { assetsRouter } from './routes/assets.js';
import { libraryRouter } from './routes/library.js';
import { systemRouter } from './routes/system.js';

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', config.trustProxy ? 1 : false);

app.use(
  helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'"],
        imgSrc: ["'self'", 'data:', 'blob:'],
        fontSrc: ["'self'", 'data:'],
        connectSrc: ["'self'"],
        objectSrc: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
    crossOriginEmbedderPolicy: false,
    crossOriginResourcePolicy: { policy: 'same-origin' },
    hsts: config.isProduction && config.appOrigin.startsWith('https://'),
    referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  }),
);
app.use(compression());
app.use(cookieParser());
app.use(express.json({ limit: '2mb' }));
app.use(express.urlencoded({ extended: false, limit: '1mb' }));
app.use(attachUser);

app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  next();
});
app.use('/api', rateLimit({ key: 'api', windowMs: 60_000, max: 600 }));

app.use('/api', systemRouter);
app.use('/api/auth', authRouter);
app.use('/api/projects', projectsRouter);
app.use('/api/assets', assetsRouter);
app.use('/api', libraryRouter);

app.use('/api', notFound);

if (fs.existsSync(config.distDir)) {
  app.use(
    express.static(config.distDir, {
      index: false,
      maxAge: '1y',
      immutable: true,
      setHeaders: (res, filePath) => {
        if (filePath.endsWith('index.html')) res.setHeader('Cache-Control', 'no-cache');
      },
    }),
  );
  app.use((req, res, next) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') return next();
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(config.distDir, 'index.html'));
  });
} else {
  app.get('/', (_req, res) => {
    res.type('text/plain').send(
      'AI PPT Studio API is running. Start the web client with `pnpm dev:web` during development, or run `pnpm build` first.',
    );
  });
}

app.use(errorHandler);

getDb();
cleanupExpiredSessions();
const cleanupTimer = setInterval(cleanupExpiredSessions, 6 * 60 * 60 * 1000);
cleanupTimer.unref();

const server = app.listen(config.port, config.host, () => {
  const addresses = Object.values(os.networkInterfaces())
    .flat()
    .filter((entry): entry is os.NetworkInterfaceInfo => Boolean(entry && entry.family === 'IPv4' && !entry.internal))
    .map((entry) => entry.address);
  console.log(`AI PPT Studio v${config.version}`);
  console.log(`Local:   http://127.0.0.1:${config.port}`);
  for (const address of addresses) console.log(`LAN:     http://${address}:${config.port}`);
  console.log(`AI:      ${config.aiConfigured ? `configured (${config.deepseekModel})` : 'NOT CONFIGURED'}`);
  console.log(`Storage: ${config.dataDir}`);
});

server.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`Port ${config.port} is already in use. Stop the other process or set PORT in .env.local.`);
  } else {
    console.error('[server]', error);
  }
  process.exit(1);
});

function shutdown(signal: string): void {
  console.log(`[server] ${signal}, shutting down`);
  server.close(() => {
    closeDb();
    process.exit(0);
  });
  setTimeout(() => process.exit(0), 5000).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('uncaughtException', (error) => {
  console.error('[uncaughtException]', error);
});
process.on('unhandledRejection', (reason) => {
  console.error('[unhandledRejection]', reason);
});
