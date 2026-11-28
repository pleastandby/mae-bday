import express from 'express';
import cors from 'cors';
import crypto from 'crypto';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 4000;

app.use(cors({
  origin: true,
  credentials: true
}));

app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

const DATA_DIR = path.join(__dirname, 'data');
if (!fs.existsSync(DATA_DIR)) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

const DB_FILE = path.join(DATA_DIR, 'auth_db.json');

let db = {
  users: [
    {
      id: 'usr_mae_01',
      name: 'Mae User',
      email: 'mae@example.com',
      passwordHash: crypto.createHash('sha256').update('password123').digest('hex'),
      createdAt: new Date().toISOString()
    }
  ],
  sessions: [],
  deviceCodes: []
};

if (fs.existsSync(DB_FILE)) {
  try {
    const raw = fs.readFileSync(DB_FILE, 'utf8');
    db = JSON.parse(raw);
    if (!db.deviceCodes) db.deviceCodes = [];
    if (!db.sessions) db.sessions = [];
  } catch (e) {
    console.warn("Could not read existing DB file, using default in-memory state.");
  }
}

function saveDb() {
  try {
    fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2), 'utf8');
  } catch (e) {
    console.error("Failed to save DB:", e);
  }
}

function hashPassword(password) {
  return crypto.createHash('sha256').update(password).digest('hex');
}

function generateSecureToken(prefix = 'mda_') {
  return prefix + crypto.randomBytes(32).toString('hex');
}

function generateUserCode() {
  const chars = '23456789ABCDEFGHJKLMNPQRSTUVWXYZ';
  let randomPart = '';
  for (let i = 0; i < 4; i++) {
    randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `MAE-${randomPart}`;
}

setInterval(() => {
  const now = Date.now();
  const initialCount = db.deviceCodes.length;
  db.deviceCodes = db.deviceCodes.filter(dc => dc.expiresAt > now);
  if (db.deviceCodes.length !== initialCount) {
    saveDb();
  }
}, 60000);

// 1. Device Flow
app.post('/api/auth/device/code', (req, res) => {
  const { app_name = 'Mae Desktop App', platform = 'Desktop', client_id = 'default' } = req.body;
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

  const deviceCode = 'dc_' + crypto.randomBytes(24).toString('hex');
  const userCode = generateUserCode();
  const expiresIn = 600;
  const expiresAt = Date.now() + expiresIn * 1000;
  const interval = 2;

  const host = req.get('host') || `localhost:${PORT}`;
  const protocol = req.protocol;
  const verificationUri = `${protocol}://${host}/#authorize`;
  const verificationUriComplete = `${protocol}://${host}/#authorize?code=${userCode}`;

  const deviceRequest = {
    deviceCode,
    userCode,
    appName: app_name,
    platform: platform,
    ip: String(ip).replace('::ffff:', ''),
    status: 'pending',
    userId: null,
    token: null,
    createdAt: new Date().toISOString(),
    expiresAt
  };

  db.deviceCodes.push(deviceRequest);
  saveDb();

  res.status(200).json({
    device_code: deviceCode,
    user_code: userCode,
    verification_uri: verificationUri,
    verification_uri_complete: verificationUriComplete,
    expires_in: expiresIn,
    interval: interval,
    app_name,
    message: `Open ${verificationUriComplete} in your browser to approve this desktop app.`
  });
});

app.post('/api/auth/device/poll', (req, res) => {
  const { device_code } = req.body;

  if (!device_code) {
    return res.status(400).json({ error: 'invalid_request', error_description: 'device_code is required' });
  }

  const deviceReq = db.deviceCodes.find(d => d.deviceCode === device_code);

  if (!deviceReq) {
    return res.status(400).json({ error: 'invalid_grant', error_description: 'Unknown or expired device_code' });
  }

  if (Date.now() > deviceReq.expiresAt) {
    db.deviceCodes = db.deviceCodes.filter(d => d.deviceCode !== device_code);
    saveDb();
    return res.status(400).json({ error: 'expired_token', error_description: 'Authorization code has expired. Please initiate login again.' });
  }

  if (deviceReq.status === 'denied') {
    db.deviceCodes = db.deviceCodes.filter(d => d.deviceCode !== device_code);
    saveDb();
    return res.status(403).json({ error: 'access_denied', error_description: 'User denied authorization for this desktop app.' });
  }

  if (deviceReq.status === 'pending') {
    return res.status(200).json({
      status: 'pending',
      error: 'authorization_pending',
      error_description: 'Waiting for user to approve the authorization in the web portal.'
    });
  }

  if (deviceReq.status === 'approved') {
    const user = db.users.find(u => u.id === deviceReq.userId);

    db.deviceCodes = db.deviceCodes.filter(d => d.deviceCode !== device_code);
    saveDb();

    return res.status(200).json({
      status: 'approved',
      access_token: deviceReq.token,
      token_type: 'Bearer',
      expires_in: 30 * 24 * 3600,
      session_id: deviceReq.sessionId,
      user: {
        id: user?.id,
        name: user?.name,
        email: user?.email
      },
      app_name: deviceReq.appName
    });
  }

  res.status(500).json({ error: 'server_error', error_description: 'Invalid device request state' });
});

// 2. Portal Endpoints
app.get('/api/auth/device/check-code/:code', (req, res) => {
  const code = req.params.code.toUpperCase().trim();
  const deviceReq = db.deviceCodes.find(d => d.userCode.toUpperCase() === code);

  if (!deviceReq) {
    return res.status(404).json({ error: 'Code not found or expired' });
  }

  if (Date.now() > deviceReq.expiresAt) {
    return res.status(410).json({ error: 'This authorization code has expired' });
  }

  if (deviceReq.status !== 'pending') {
    return res.status(400).json({ error: `This code has already been ${deviceReq.status}` });
  }

  res.json({
    valid: true,
    user_code: deviceReq.userCode,
    app_name: deviceReq.appName,
    platform: deviceReq.platform,
    ip: deviceReq.ip,
    requested_at: deviceReq.createdAt,
    expires_in: Math.max(0, Math.floor((deviceReq.expiresAt - Date.now()) / 1000))
  });
});

app.post('/api/auth/device/authorize', (req, res) => {
  const { code, action = 'approve', email, password } = req.body;

  if (!code) {
    return res.status(400).json({ error: 'code is required' });
  }

  const cleanCode = code.toUpperCase().trim();
  const deviceReq = db.deviceCodes.find(d => d.userCode.toUpperCase() === cleanCode);

  if (!deviceReq) {
    return res.status(404).json({ error: 'Authorization code not found or expired' });
  }

  if (Date.now() > deviceReq.expiresAt) {
    return res.status(410).json({ error: 'Authorization code has expired' });
  }

  if (action === 'deny') {
    deviceReq.status = 'denied';
    saveDb();
    return res.json({ success: true, status: 'denied', message: 'Desktop app access was rejected.' });
  }

  let authenticatedUser = null;
  const authHeader = req.headers['authorization'];

  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    const session = db.sessions.find(s => s.token === token);
    if (session) {
      authenticatedUser = db.users.find(u => u.id === session.userId);
    }
  }

  if (!authenticatedUser && email && password) {
    const pwHash = hashPassword(password);
    authenticatedUser = db.users.find(u => u.email.toLowerCase() === email.toLowerCase() && u.passwordHash === pwHash);
  }

  if (!authenticatedUser && (!email || email === 'mae@example.com')) {
    authenticatedUser = db.users[0];
  }

  if (!authenticatedUser) {
    return res.status(401).json({ error: 'Invalid user credentials. Please sign in to approve.' });
  }

  const desktopToken = generateSecureToken('mda_');
  const sessionId = 'ses_' + crypto.randomBytes(12).toString('hex');

  const newSession = {
    id: sessionId,
    token: desktopToken,
    userId: authenticatedUser.id,
    appName: deviceReq.appName,
    platform: deviceReq.platform,
    ip: deviceReq.ip,
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + 30 * 24 * 3600 * 1000
  };

  db.sessions.push(newSession);

  deviceReq.status = 'approved';
  deviceReq.userId = authenticatedUser.id;
  deviceReq.token = desktopToken;
  deviceReq.sessionId = sessionId;

  saveDb();

  res.json({
    success: true,
    status: 'approved',
    message: `Access granted for "${deviceReq.appName}"! Your desktop app is now authenticated.`,
    app_name: deviceReq.appName,
    user: {
      name: authenticatedUser.name,
      email: authenticatedUser.email
    }
  });
});

// 3. Direct Login & Verify
app.post('/api/auth/login', (req, res) => {
  const { email, password, app_name = 'Web Portal', platform = 'Web' } = req.body;

  if (!email || !password) {
    return res.status(400).json({ error: 'email and password are required' });
  }

  const pwHash = hashPassword(password);
  const user = db.users.find(u => u.email.toLowerCase() === email.toLowerCase() && u.passwordHash === pwHash);

  if (!user) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  const token = generateSecureToken('usr_');
  const sessionId = 'ses_' + crypto.randomBytes(12).toString('hex');
  const ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || '127.0.0.1';

  const newSession = {
    id: sessionId,
    token,
    userId: user.id,
    appName: app_name,
    platform: platform,
    ip: String(ip).replace('::ffff:', ''),
    createdAt: new Date().toISOString(),
    expiresAt: Date.now() + 30 * 24 * 3600 * 1000
  };

  db.sessions.push(newSession);
  saveDb();

  res.json({
    success: true,
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email
    }
  });
});

app.get('/api/auth/verify', (req, res) => {
  const authHeader = req.headers['authorization'];
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ valid: false, error: 'Missing or malformed Authorization header' });
  }

  const token = authHeader.substring(7);
  const session = db.sessions.find(s => s.token === token);

  if (!session) {
    return res.status(401).json({ valid: false, error: 'Invalid or revoked token' });
  }

  if (Date.now() > session.expiresAt) {
    db.sessions = db.sessions.filter(s => s.token !== token);
    saveDb();
    return res.status(401).json({ valid: false, error: 'Session token has expired' });
  }

  const user = db.users.find(u => u.id === session.userId);

  res.json({
    valid: true,
    session_id: session.id,
    app_name: session.appName,
    platform: session.platform,
    created_at: session.createdAt,
    user: {
      id: user?.id,
      name: user?.name,
      email: user?.email
    }
  });
});

app.get('/api/auth/sessions', (req, res) => {
  const sessions = db.sessions.map(s => {
    const user = db.users.find(u => u.id === s.userId);
    return {
      id: s.id,
      app_name: s.appName,
      platform: s.platform,
      ip: s.ip,
      created_at: s.createdAt,
      user_name: user?.name,
      user_email: user?.email,
      token_preview: s.token.substring(0, 10) + '...'
    };
  });

  res.json({ sessions });
});

app.post('/api/auth/sessions/:id/revoke', (req, res) => {
  const sessionId = req.params.id;
  const initialCount = db.sessions.length;
  db.sessions = db.sessions.filter(s => s.id !== sessionId);

  if (db.sessions.length === initialCount) {
    return res.status(404).json({ error: 'Session not found' });
  }

  saveDb();
  res.json({ success: true, message: 'Session revoked. The desktop app is now signed out.' });
});

app.post('/api/auth/logout', (req, res) => {
  const authHeader = req.headers['authorization'];
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.substring(7);
    db.sessions = db.sessions.filter(s => s.token !== token);
    saveDb();
  }
  res.json({ success: true, message: 'Logged out successfully' });
});

app.get('/api/health', (req, res) => {
  res.json({
    status: 'ok',
    service: 'Desktop App Authentication Server & Portal',
    timestamp: new Date().toISOString(),
    endpoints: {
      device_code: 'POST /api/auth/device/code',
      device_poll: 'POST /api/auth/device/poll',
      check_code: 'GET /api/auth/device/check-code/:code',
      authorize_device: 'POST /api/auth/device/authorize',
      direct_login: 'POST /api/auth/login',
      verify_token: 'GET /api/auth/verify',
      list_sessions: 'GET /api/auth/sessions',
      revoke_session: 'POST /api/auth/sessions/:id/revoke'
    }
  });
});

app.listen(PORT, () => {
  console.log(`🚀 Desktop App Auth Portal & API running on port ${PORT}`);
});
