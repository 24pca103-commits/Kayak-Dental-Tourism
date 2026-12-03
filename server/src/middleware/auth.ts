import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import prisma, { isDbOnline } from '../config/prisma';
import { getJwtSecret } from './security';

export interface AuthRequest extends Request {
  user?: { id: string; role: string };
}

/**
 * Requires a valid, signed JWT. There are deliberately no bypasses:
 * no "dev mode" pass-through and no hardcoded tokens.
 */
export const protect = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    res.status(401).json({ success: false, message: 'Please log in to continue.' });
    return;
  }

  const token = authHeader.slice(7).trim();
  let decoded: { id: string; role: string };
  try {
    decoded = jwt.verify(token, getJwtSecret(), { algorithms: ['HS256'] }) as { id: string; role: string };
  } catch {
    res.status(401).json({ success: false, message: 'Your session has expired. Please log in again.' });
    return;
  }

  let role = decoded.role;
  const userId = parseInt(decoded.id, 10);

  // When the database is available, the stored role is authoritative and a
  // deleted user can no longer use an old token.
  if (isDbOnline() && !isNaN(userId) && userId > 0) {
    try {
      const user = await prisma.user.findUnique({ where: { id: userId }, select: { role: true } });
      if (!user) {
        res.status(401).json({ success: false, message: 'Your account could not be found. Please log in again.' });
        return;
      }
      role = user.role;
    } catch {
      // DB hiccup: fall back to the signed token's role.
    }
  }

  req.user = { id: String(decoded.id), role };
  next();
};

export const adminOnly = (req: AuthRequest, res: Response, next: NextFunction): void => {
  if (req.user?.role !== 'admin') {
    res.status(403).json({ success: false, message: 'Only admins can do this.' });
    return;
  }
  next();
};
