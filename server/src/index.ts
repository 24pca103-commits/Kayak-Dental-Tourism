// Load .env FIRST, before any other module reads process.env at import time
// (e.g. the Cloudinary config). On cPanel the .env file lives in the app root.
import 'dotenv/config';
import net from 'net';
import express from 'express';
import cors from 'cors';
import path from 'path';
import prisma, { setDbConnected } from './config/prisma';
import authRoutes from './routes/auth';
import doctorRoutes from './routes/doctors';
import serviceRoutes from './routes/services';
import appointmentRoutes from './routes/appointments';
import testimonialRoutes from './routes/testimonials';
import faqRoutes from './routes/faqs';
import feedbackRoutes from './routes/feedback';
import mediaRoutes from './routes/media';

import { seedInitialData } from './seed';
import { securityHeaders, rateLimit } from './middleware/security';

const app = express();
app.disable('x-powered-by');
// Behind the hosting proxy (cPanel/Passenger, Render, ...): trust the first hop so req.ip is the real client IP (used by rate limiting).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// Quick TCP probe of the DATABASE_URL host so startup doesn't hang when the DB is down.
const probeDatabase = (): Promise<boolean> => {
  let host = '127.0.0.1';
  let port = 3306;
  try {
    const u = new URL(process.env.DATABASE_URL || '');
    host = u.hostname || host;
    port = Number(u.port) || port;
  } catch {
    return Promise.resolve(false);
  }
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (ok: boolean) => {
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(3000);
    socket.once('connect', () => done(true));
    socket.once('error', () => done(false));
    socket.once('timeout', () => done(false));
    socket.connect(port, host);
  });
};

(async () => {
  if (process.env.DATABASE_URL && (await probeDatabase())) {
    try {
      await prisma.$connect();
      await prisma.$queryRaw`SELECT 1`;
      setDbConnected(true);
      console.log('✅ Database connected — MariaDB/MySQL is the source of truth');
      await seedInitialData();
      return;
    } catch (err) {
      console.warn('⚠️  Database reachable but connection failed:', (err as Error).message.split('\n')[0]);
    }
  }
  setDbConnected(false);
  console.log('💾 Database offline — using JSON file storage in /data');
})();

// ── CORS ──────────────────────────────────────────────
// Auth uses Bearer tokens (not cookies), so credentials are never needed.
// Set CORS_ORIGINS="https://site.com,https://admin.site.com" to restrict origins.
const allowedOrigins = (process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim().replace(/\/$/, ''))
  .filter(Boolean);
app.use(
  cors({
    origin: (origin, cb) => {
      if (!origin || allowedOrigins.length === 0) return cb(null, true);
      const ok =
        allowedOrigins.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin);
      cb(null, ok);
    },
    credentials: false,
  })
);
app.use(securityHeaders);

// ── Body parsing ──────────────────────────────────────
// Appointment bookings may carry compressed photo/PDF attachments as data URLs,
// so only those routes get a larger limit. Everything else stays small.
const largeJson = express.json({ limit: '35mb' });
const smallJson = express.json({ limit: '1mb' });
const largeBodyRoute = /^\/(api\/)?appointments(\/[^/]+)?\/?$/;
app.use((req, res, next) =>
  (req.method === 'POST' || req.method === 'PUT') && largeBodyRoute.test(req.path)
    ? largeJson(req, res, next)
    : smallJson(req, res, next)
);
app.use(express.urlencoded({ limit: '1mb', extended: true }));

// ── Rate limiting ─────────────────────────────────────
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: 'Too many login attempts. Please wait 15 minutes and try again.',
});
const publicWriteLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  max: 30,
  message: 'Too many submissions from this device. Please try again later.',
});
app.use(['/api/auth/login', '/auth/login'], loginLimiter);
app.use((req, res, next) => {
  if (req.method === 'POST' && /^\/(api\/)?(appointments(\/upload)?|feedback)\/?$/.test(req.path)) {
    return publicWriteLimiter(req, res, next);
  }
  next();
});

// ── Static uploads ────────────────────────────────────
// nosniff + a locked-down CSP stop uploaded files from executing as pages;
// anything that is not an image/video/PDF is forced to download.
// Also served under /api/uploads: on cPanel only /api/* is routed to this Node app
// (the site's .htaccess redirects /uploads/* there).
app.use(
  ['/uploads', '/api/uploads'],
  express.static(path.join(__dirname, '../uploads'), {
    dotfiles: 'deny',
    index: false,
    setHeaders: (res, filePath) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox");
      if (!/\.(jpe?g|png|gif|webp|heic|heif|mp4|webm|mov|m4v|ogv|3gp|mkv|avi|flv|wmv|ts|pdf)$/i.test(filePath)) {
        res.setHeader('Content-Disposition', 'attachment');
      }
    },
  })
);

// Routes mounted with /api and directly (handles any VITE_API_URL format)
app.use('/api/auth', authRoutes);
app.use('/auth', authRoutes);

app.use('/api/doctors', doctorRoutes);
app.use('/doctors', doctorRoutes);

app.use('/api/services', serviceRoutes);
app.use('/services', serviceRoutes);

app.use('/api/appointments', appointmentRoutes);
app.use('/appointments', appointmentRoutes);

app.use('/api/testimonials', testimonialRoutes);
app.use('/testimonials', testimonialRoutes);

app.use('/api/faqs', faqRoutes);
app.use('/faqs', faqRoutes);

app.use('/api/media', mediaRoutes);
app.use('/media', mediaRoutes);

app.use('/api/feedback', feedbackRoutes);
app.use('/feedback', feedbackRoutes);

// Health check
app.get('/api/health', (_req, res) => {
  res.json({ status: 'OK', message: 'KAYAL Dental MySQL API is running 🦷' });
});
app.get('/health', (_req, res) => {
  res.json({ status: 'OK', message: 'KAYAL Dental MySQL API is running 🦷' });
});

// 404 handler
app.use((_req, res) => {
  res.status(404).json({ success: false, message: 'Sorry, we could not find what you were looking for.' });
});

// Central error handler — never leak stack traces or internals to clients.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ success: false, message: 'Request is too large. Please attach smaller files.' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'Something went wrong with your request. Please try again.' });
    return;
  }
  if (err?.name === 'MulterError' || err?.message === 'Only image files are allowed') {
    res.status(400).json({
      success: false,
      message:
        err?.code === 'LIMIT_FILE_SIZE'
          ? 'This file is too large. Please choose a smaller file.'
          : err?.message === 'Only image files are allowed'
            ? 'Please choose an image file (JPG, PNG or WebP).'
            : 'This file could not be uploaded. Please try a different file.',
    });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});

export default app;
