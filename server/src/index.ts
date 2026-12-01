import net from 'net';
import express from 'express';
import cors from 'cors';
import path from 'path';
import dotenv from 'dotenv';
import prisma, { setDbConnected } from './config/prisma';
import authRoutes from './routes/auth';
import doctorRoutes from './routes/doctors';
import serviceRoutes from './routes/services';
import appointmentRoutes from './routes/appointments';
import testimonialRoutes from './routes/testimonials';
import faqRoutes from './routes/faqs';
import feedbackRoutes from './routes/feedback';

import { seedInitialData } from './seed';
import { securityHeaders, rateLimit } from './middleware/security';

dotenv.config();

const app = express();
app.disable('x-powered-by');
// Behind Render/Vercel proxies: trust the first hop so req.ip is the real client IP (used by rate limiting).
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

// Check if MySQL port 3306 is active before attempting Prisma connect
const checkMySqlConnection = (): Promise<boolean> => {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    socket.setTimeout(400);
    socket.on('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.on('error', () => {
      socket.destroy();
      resolve(false);
    });
    socket.on('timeout', () => {
      socket.destroy();
      resolve(false);
    });
    socket.connect(3306, '127.0.0.1');
  });
};

checkMySqlConnection().then(async (isAlive) => {
  if (isAlive) {
    try {
      await prisma.$connect();
      console.log('✅ MySQL connected successfully via Prisma');
      setDbConnected(true);
      await seedInitialData();
    } catch {
      setDbConnected(false);
      console.log('💾 Storage: Resilient Disk Storage Active (Appointments, Feedbacks, Doctors & Services)');
    }
  } else {
    setDbConnected(false);
    console.log('💾 Storage: Resilient Disk Storage Active (Appointments, Feedbacks, Doctors & Services)');
  }
});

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
app.use(
  '/uploads',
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
  res.status(404).json({ success: false, message: 'Route not found' });
});

// Central error handler — never leak stack traces or internals to clients.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
app.use((err: any, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (err?.type === 'entity.too.large') {
    res.status(413).json({ success: false, message: 'Request is too large. Please attach smaller files.' });
    return;
  }
  if (err?.type === 'entity.parse.failed') {
    res.status(400).json({ success: false, message: 'Malformed request body' });
    return;
  }
  if (err?.name === 'MulterError' || err?.message === 'Only image files are allowed') {
    res.status(400).json({ success: false, message: err.message || 'Invalid file upload' });
    return;
  }
  console.error('Unhandled error:', err);
  res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
});

app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});

export default app;
