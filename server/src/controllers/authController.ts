import crypto from 'crypto';
import { Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import prisma, { isDbOnline } from '../config/prisma';
import { getJwtSecret, cleanStr, isValidEmail } from '../middleware/security';

const ENV_ADMIN_ID = 'env-admin';
const BCRYPT_RE = /^\$2[aby]\$\d{2}\$/;

const generateToken = (id: string | number, role: string): string =>
  jwt.sign({ id: String(id), role }, getJwtSecret(), { expiresIn: '12h', algorithm: 'HS256' });

const safeEqual = (a: string, b: string): boolean => {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
};

/**
 * Admin credentials configured through the environment. This lets the admin
 * panel work even when MySQL is not available (disk-storage mode).
 *   ADMIN_EMAIL + ADMIN_PASSWORD_HASH (bcrypt, preferred) or ADMIN_PASSWORD
 * A development-only default exists solely when NODE_ENV=development.
 */
const getEnvAdmin = (): { email: string; name: string; password?: string; hash?: string } | null => {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const password = process.env.ADMIN_PASSWORD;
  const hash = process.env.ADMIN_PASSWORD_HASH?.trim();
  const name = process.env.ADMIN_NAME || 'Admin';

  if (email && (hash || password)) return { email, name, password, hash };

  if (process.env.NODE_ENV === 'development') {
    return { email: email || 'admin@kayaldental.com', name, password: 'Admin@1234' };
  }
  return null;
};

const verifyEnvAdmin = async (email: string, password: string) => {
  const admin = getEnvAdmin();
  if (!admin || !safeEqual(email, admin.email)) return null;
  const ok = admin.hash ? await bcrypt.compare(password, admin.hash) : safeEqual(password, admin.password || '');
  return ok ? admin : null;
};

export const login = async (req: Request, res: Response): Promise<void> => {
  try {
    const email = cleanStr(req.body?.email, 254).toLowerCase();
    const password = typeof req.body?.password === 'string' ? req.body.password : '';

    if (!email || !password || !isValidEmail(email) || password.length > 200) {
      res.status(400).json({ success: false, message: 'Please enter your email and password.' });
      return;
    }

    // 1. Database users (when MySQL is online)
    if (isDbOnline()) {
      try {
        const user = await prisma.user.findUnique({ where: { email } });
        if (user) {
          let ok = false;
          if (BCRYPT_RE.test(user.password)) {
            ok = await bcrypt.compare(password, user.password);
          } else if (safeEqual(password, user.password)) {
            // Legacy plaintext password: accept once and upgrade to a bcrypt hash.
            ok = true;
            await prisma.user
              .update({ where: { id: user.id }, data: { password: await bcrypt.hash(password, 12) } })
              .catch(() => undefined);
          }
          if (!ok) {
            res.status(401).json({ success: false, message: 'Invalid email or password' });
            return;
          }
          res.json({
            success: true,
            token: generateToken(user.id, user.role),
            user: { id: user.id, _id: String(user.id), name: user.name, email: user.email, role: user.role },
          });
          return;
        }
      } catch (dbErr) {
        console.warn('[Auth] Database lookup failed, trying environment admin:', (dbErr as Error)?.message);
      }
    }

    // 2. Environment-configured admin
    const envAdmin = await verifyEnvAdmin(email, password);
    if (envAdmin) {
      res.json({
        success: true,
        token: generateToken(ENV_ADMIN_ID, 'admin'),
        user: { id: ENV_ADMIN_ID, _id: ENV_ADMIN_ID, name: envAdmin.name, email: envAdmin.email, role: 'admin' },
      });
      return;
    }

    if (!getEnvAdmin() && !isDbOnline()) {
      console.warn('[Auth] Login attempted but no admin account is configured. Set ADMIN_EMAIL and ADMIN_PASSWORD.');
    }
    res.status(401).json({ success: false, message: 'Invalid email or password' });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};

export const getMe = async (req: Request & { user?: { id: string; role: string } }, res: Response): Promise<void> => {
  try {
    const rawId = req.user?.id || '';

    if (rawId === ENV_ADMIN_ID) {
      const admin = getEnvAdmin();
      res.json({
        success: true,
        user: { id: ENV_ADMIN_ID, _id: ENV_ADMIN_ID, name: admin?.name || 'Admin', email: admin?.email || '', role: 'admin' },
      });
      return;
    }

    const id = parseInt(rawId, 10);
    if (!id || !isDbOnline()) {
      res.status(401).json({ success: false, message: 'Please log in to continue.' });
      return;
    }

    const user = await prisma.user.findUnique({
      where: { id },
      select: { id: true, name: true, email: true, phone: true, role: true, createdAt: true },
    });

    if (!user) {
      res.status(404).json({ success: false, message: 'Your account could not be found. Please log in again.' });
      return;
    }

    res.json({ success: true, user: { ...user, _id: String(user.id) } });
  } catch (error) {
    console.error('getMe error:', error);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
};
