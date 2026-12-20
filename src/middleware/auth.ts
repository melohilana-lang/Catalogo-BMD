import type { Request, Response, NextFunction } from 'express';
import { eq } from 'drizzle-orm';
import { adminAuth } from '../lib/firebase-admin.ts';
import { verifySessionToken } from '../server/cryptoAuth.ts';
import { db } from '../db/index.ts';
import { customers, users } from '../db/schema.ts';

// Initial workspace owner admin email
export const INITIAL_ADMIN_EMAIL = 'melo.hilana@gmail.com';

export interface AuthActor {
  type: 'firebase' | 'session';
  uid?: string;
  email: string;
  role: 'admin' | 'customer';
  customerId?: number;
  displayName?: string;
}

export interface AuthRequest extends Request {
  actor?: AuthActor;
}

async function resolveBearerActor(authHeader?: string): Promise<AuthActor | null> {
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return null;
  }
  const token = authHeader.slice('Bearer '.length).trim();
  if (!token) return null;

  // 1. Check server-signed B2B session token (v2.*)
  if (token.startsWith('v2.')) {
    const payload = verifySessionToken(token);
    if (!payload) return null;
    return {
      type: 'session',
      email: payload.email,
      role: payload.role,
      customerId: payload.customerId,
    };
  }

  // 2. Otherwise verify Firebase Auth ID token cryptographically
  try {
    const decoded = await adminAuth.verifyIdToken(token);
    const email = (decoded.email ?? '').toLowerCase();
    const isInitialAdmin = email === INITIAL_ADMIN_EMAIL.toLowerCase();
    const defaultRole = isInitialAdmin ? 'admin' : 'customer';

    const upserted = await db
      .insert(users)
      .values({
        uid: decoded.uid,
        email,
        displayName: decoded.name ?? null,
        role: defaultRole,
      })
      .onConflictDoUpdate({
        target: users.uid,
        set: {
          email,
          displayName: decoded.name ?? null,
          updatedAt: new Date(),
        },
      })
      .returning();

    const dbUser = upserted[0];
    const resolvedRole: 'admin' | 'customer' =
      isInitialAdmin || dbUser?.role === 'admin' ? 'admin' : 'customer';

    let customerId: number | undefined;
    if (email) {
      const matchedCustomer = await db
        .select({ id: customers.id })
        .from(customers)
        .where(eq(customers.email, email))
        .limit(1);
      if (matchedCustomer[0]) {
        customerId = matchedCustomer[0].id;
      }
    }

    return {
      type: 'firebase',
      uid: decoded.uid,
      email,
      role: resolvedRole,
      customerId,
      displayName: decoded.name ?? undefined,
    };
  } catch (error) {
    console.error('Failed to verify Bearer token:', error);
    return null;
  }
}

export const optionalAuth = async (
  req: AuthRequest,
  _res: Response,
  next: NextFunction
): Promise<void> => {
  try {
    const actor = await resolveBearerActor(req.headers.authorization);
    if (actor) {
      req.actor = actor;
    }
  } catch {
    // Non-blocking for public catalog routes
  }
  next();
};

export const requireAuth = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const actor = await resolveBearerActor(req.headers.authorization);
  if (!actor) {
    res.status(401).json({ error: 'Sessão expirada ou não autenticada. Faça login novamente.' });
    return;
  }
  req.actor = actor;
  next();
};

export const requireAdmin = async (
  req: AuthRequest,
  res: Response,
  next: NextFunction
): Promise<void> => {
  const actor = await resolveBearerActor(req.headers.authorization);
  if (!actor) {
    res.status(401).json({ error: 'Autenticação administrativa necessária.' });
    return;
  }
  if (actor.role !== 'admin') {
    res.status(403).json({ error: 'Acesso restrito a administradores autorizados.' });
    return;
  }
  req.actor = actor;
  next();
};
