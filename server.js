
import http from 'node:http';
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';

const ADMIN_UID = 'mbYMqJC4fHUgf1Mf3IhzyEeOa982';
const API_KEY = process.env.FIREBASE_API_KEY;

let firebaseReady = false;

try {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_JSON;

  if (raw) {
    const serviceAccount = JSON.parse(raw);
    serviceAccount.private_key =
      serviceAccount.private_key?.replace(/\\n/g, '\n');

    initializeApp({
      credential: cert(serviceAccount)
    });

    firebaseReady = true;
    console.log('Firebase Admin initialized');
  } else {
    console.error('Firebase service account is missing');
  }
} catch (error) {
  console.error('Firebase initialization failed:', error.message);
}

const attempts = new Map();

function send(res, status, data) {
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS'
  });
  res.end(JSON.stringify(data));
}

async function readBody(req) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 100000) {
      throw new Error('Request too large');
    }
  }
  return JSON.parse(body || '{}');
}

function rateLimited(req) {
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress;
  const now = Date.now();
  const entry = attempts.get(ip);

  if (!entry || now - entry.start > 10 * 60 * 1000) {
    attempts.set(ip, { start: now, count: 1 });
    return false;
  }

  entry.count++;
  return entry.count > 10;
}

async function verifyAdmin(req) {
  if (!firebaseReady) throw new Error('SERVER_NOT_READY');

  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ')
    ? header.substring(7)
    : '';

  if (!token) throw new Error('TOKEN_REQUIRED');

  const decoded = await getAuth().verifyIdToken(token);

  if (decoded.uid !== ADMIN_UID) {
    throw new Error('NOT_ADMIN');
  }

  return decoded;
}

const server = http.createServer(async (req, res) => {
  if (req.method === 'OPTIONS') {
    return send(res, 200, { ok: true });
  }

  const path = new URL(req.url, 'http://localhost').pathname;

  if (req.method === 'GET' && path === '/') {
    return send(res, 200, {
      status: 'ok',
      service: 'Fidel API'
    });
  }

  if (req.method === 'GET' && path === '/health') {
    return send(res, 200, {
      service: 'Fidel API',
      firebaseAdminReady: firebaseReady
    });
  }

  if (req.method === 'POST' && path === '/admin/login') {
    if (rateLimited(req)) {
      return send(res, 429, { error: 'TOO_MANY_ATTEMPTS' });
    }

    if (!API_KEY || !firebaseReady) {
      return send(res, 503, { error: 'SERVER_NOT_READY' });
    }

    try {
      const body = await readBody(req);
      const email = String(body.email || '').trim();
      const password = String(body.password || '');

      if (!email || !password) {
        return send(res, 400, { error: 'EMAIL_AND_PASSWORD_REQUIRED' });
      }

      const response = await fetch(
        'https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' +
          encodeURIComponent(API_KEY),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            email,
            password,
            returnSecureToken: true
          }),
          signal: AbortSignal.timeout(15000)
        }
      );

      const data = await response.json();

      if (!response.ok) {
        return send(res, 401, {
          error: 'LOGIN_FAILED',
          message: data.error?.message || 'Authentication failed'
        });
      }

      const decoded = await getAuth().verifyIdToken(data.idToken);

      if (decoded.uid !== ADMIN_UID) {
        return send(res, 403, { error: 'NOT_ADMIN' });
      }

      return send(res, 200, {
        success: true,
        uid: decoded.uid,
        idToken: data.idToken,
        refreshToken: data.refreshToken,
        expiresIn: data.expiresIn
      });

    } catch (error) {
      console.error('Login error:', error.message);
      return send(res, 500, { error: 'LOGIN_SERVER_ERROR' });
    }
  }

  if (req.method === 'POST' && path === '/admin/refresh') {
    if (!API_KEY || !firebaseReady) {
      return send(res, 503, { error: 'SERVER_NOT_READY' });
    }

    try {
      const body = await readBody(req);
      const refreshToken = String(body.refreshToken || '');

      if (!refreshToken) {
        return send(res, 400, { error: 'REFRESH_TOKEN_REQUIRED' });
      }

      const response = await fetch(
        'https://securetoken.googleapis.com/v1/token?key=' +
          encodeURIComponent(API_KEY),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/x-www-form-urlencoded'
          },
          body: new URLSearchParams({
            grant_type: 'refresh_token',
            refresh_token: refreshToken
          }),
          signal: AbortSignal.timeout(15000)
        }
      );

      const data = await response.json();

      if (!response.ok) {
        return send(res, 401, { error: 'REFRESH_FAILED' });
      }

      const decoded = await getAuth().verifyIdToken(data.id_token);

      if (decoded.uid !== ADMIN_UID) {
        return send(res, 403, { error: 'NOT_ADMIN' });
      }

      return send(res, 200, {
        success: true,
        uid: decoded.uid,
        idToken: data.id_token,
        refreshToken: data.refresh_token,
        expiresIn: data.expires_in
      });

    } catch (error) {
      console.error('Refresh error:', error.message);
      return send(res, 500, { error: 'REFRESH_SERVER_ERROR' });
    }
  }

  if (req.method === 'GET' && path === '/admin/me') {
    try {
      const user = await verifyAdmin(req);
      return send(res, 200, {
        authenticated: true,
        uid: user.uid
      });
    } catch (error) {
      return send(res, 401, { error: 'UNAUTHORIZED' });
    }
  }

  return send(res, 404, { error: 'NOT_FOUND' });
});

const PORT = process.env.PORT || 3000;

server.listen(PORT, '0.0.0.0', () => {
  console.log(`Fidel API running on port ${PORT}`);
});
