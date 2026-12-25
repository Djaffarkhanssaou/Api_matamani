// MATAMANI API
require('dotenv').config();
const http    = require('http');
const path    = require('path');
const express = require('express');
const cors    = require('cors');
const helmet  = require('helmet');
const morgan  = require('morgan');
const rateLimit = require('express-rate-limit');
const jwt     = require('jsonwebtoken');
const ipClient = require('./middleware/ip');
const { JWT_OPTIONS } = require('./middleware/auth');

const PRODUCTION = process.env.NODE_ENV === 'production';

// Un secret faible permettrait de fabriquer des jetons valides
const secret = process.env.JWT_SECRET || '';
if (secret.length < 32) {
  if (PRODUCTION) {
    console.error('JWT_SECRET doit contenir au moins 32 caractères aléatoires. Arrêt.');
    process.exit(1);
  }
  console.warn('Attention : JWT_SECRET est trop court. Générez-en un avec : node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'hex\'))"');
}

// Codes de confirmation : CODE_CANAL=email (Brevo) ou sms (DexNotify, par défaut)
if (PRODUCTION && process.env.SMS_VERIFICATION !== 'false') {
  if (process.env.CODE_CANAL === 'email') {
    if (!process.env.BREVO_API_KEY || !process.env.EMAIL_EXPEDITEUR)
      console.warn('Attention : BREVO_API_KEY ou EMAIL_EXPEDITEUR manquante, aucun code ne peut être envoyé par email.');
  } else if (!process.env.DEXNOTIFY_API_KEY) {
    console.error("DEXNOTIFY_API_KEY manquante : impossible d'envoyer les codes SMS d'inscription (ou choisissez CODE_CANAL=email). Arrêt.");
    process.exit(1);
  } else if (process.env.DEXNOTIFY_API_KEY.startsWith('dxn_stag_')) {
    console.warn('Attention : clé DexNotify de test (dxn_stag_) en production, aucun SMS réel ne sera envoyé.');
  }
}

const db = require('./config/database');
const { migrate } = require('./config/migrate');

const app    = express();
const server = http.createServer(app);

if (process.env.TRUST_PROXY) app.set('trust proxy', process.env.TRUST_PROXY === 'true' ? 1 : process.env.TRUST_PROXY);

require('./websocket/ws_server').init(server);

// ─── Sécurité ─────────────────────────────────────────────────────────────
app.disable('x-powered-by');
app.use(helmet({ crossOriginResourcePolicy: { policy: 'cross-origin' } }));
app.use(morgan(PRODUCTION ? 'combined' : 'dev'));

// Les applications mobiles n'envoient pas d'en-tête Origin : elles sont acceptées.
// Les navigateurs ne sont acceptés que depuis les origines listées.
const originesAutorisees = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',').map(o => o.trim()).filter(Boolean);
app.use(cors({
  origin: (origin, cb) => {
    if (!origin || originesAutorisees.includes(origin)) return cb(null, true);
    return cb(null, false);
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
  maxAge: 600,
}));

// Les requêtes authentifiées sont comptées par utilisateur, les autres par adresse IP.
// Le jeton est vérifié : sinon, il suffirait d'en inventer un nouveau à chaque requête pour échapper à la limite.
app.use('/api', rateLimit({
  windowMs: 15 * 60 * 1000, max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 1000,
  standardHeaders: true, legacyHeaders: false, validate: false,
  keyGenerator: (req) => {
    const auth = req.headers.authorization || '';
    if (auth.startsWith('Bearer ')) {
      try { return 'compte:' + jwt.verify(auth.slice(7), process.env.JWT_SECRET, JWT_OPTIONS).id; } catch { /* jeton invalide : compté par IP */ }
    }
    return 'ip:' + ipClient(req);
  },
  message: { success: false, message: 'Trop de requêtes. Patientez quelques minutes.' },
}));

app.use(express.json({ limit: '200kb' }));
app.use(express.urlencoded({ extended: false, limit: '200kb' }));

app.use('/uploads', express.static(require('./middleware/upload').DOSSIER_PUBLIC, {
  dotfiles: 'deny',
  index: false,
  setHeaders: (res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox");
  },
}));

// Image absente du disque (serveur redémarré) : reprise dans la base
app.use('/uploads', require('./services/fichiers').servir);
for (const [nom, dossier] of Object.entries(require('./services/photos').DOSSIERS))
  app.use(`/photos/${nom}`, express.static(dossier, { index: false, maxAge: '7d' }));

// ─── Routes ───────────────────────────────────────────────────────────────
app.use('/api/auth',          require('./routes/auth.routes'));
app.use('/api/restaurants',   require('./routes/restaurants.routes'));
app.use('/api/commandes',     require('./routes/commandes.routes'));
app.use('/api/reservations',  require('./routes/reservations.routes'));
app.use('/api/notifications', require('./routes/notifications.routes'));
app.use('/api/livreur',       require('./routes/livreur.routes'));
app.use('/api/admin',         require('./routes/admin.routes'));
app.use('/api/evenements',    require('./routes/evenements.routes'));
app.use('/api/promotions',    require('./routes/promotions.routes'));
app.use('/api/publicites',    require('./routes/publicites.routes'));
app.use('/api/reclamations',  require('./routes/reclamations.routes'));
app.use('/api',               require('./routes/avis.routes'));

app.get('/api/health', (req, res) => {
  res.json({ status: 'ok', service: 'MATAMANI API', version: '1.2.0', canal_code: process.env.CODE_CANAL === 'email' ? 'email' : 'sms',
    sms: require('./services/sms').etat(), email: require('./services/email').etat(), push: require('./services/push').etat(), timestamp: new Date().toISOString() });
});

app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Ressource introuvable' });
});

app.use((error, req, res, next) => { // eslint-disable-line no-unused-vars
  if (error.code === 'LIMIT_FILE_SIZE')
    return res.status(413).json({ success: false, message: 'Fichier trop volumineux (5 Mo maximum)' });
  if (error.code === 'FORMAT_FICHIER' || error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT')
    return res.status(400).json({ success: false, message: 'Fichier refusé : utilisez une image JPG, PNG ou WEBP' });
  if (error.type === 'entity.parse.failed')
    return res.status(400).json({ success: false, message: 'Requête invalide' });
  if (error.type === 'entity.too.large')
    return res.status(413).json({ success: false, message: 'Requête trop volumineuse' });
  console.error('Erreur serveur :', error);
  res.status(500).json({ success: false, message: 'Une erreur interne est survenue' });
});

// ─── Démarrage ────────────────────────────────────────────────────────────
const PORT = parseInt(process.env.PORT, 10) || 4000;

async function demarrer() {
  try {
    const conn = await db.getConnection();
    conn.release();
    await migrate(db);
  } catch (e) {
    console.error('Base de données inaccessible :', e.message);
    process.exit(1);
  }
  // Confort : un échec ici ne doit pas empêcher l'API de démarrer
  try {
    await require('./services/photos').completerRestaurants(db);
    const { DOSSIER_PUBLIC, DOSSIER_PRIVE } = require('./middleware/upload');
    await require('./services/fichiers').importer(db, DOSSIER_PUBLIC, DOSSIER_PRIVE);
    await require('./services/fichiers').nettoyer(db);
  } catch (e) { console.error('Photos :', e.message); }
  require('./services/taches').demarrer();
  server.listen(PORT, () => {
    console.log(`MATAMANI API démarrée sur le port ${PORT}`);
    console.log(`  REST      : http://localhost:${PORT}/api`);
    console.log(`  WebSocket : ws://localhost:${PORT}/ws`);
    console.log(`  SMS       : ${require('./services/sms').etat()}`);
  });
}

if (require.main === module) demarrer();

module.exports = { app, server, demarrer };
