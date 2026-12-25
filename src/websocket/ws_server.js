const { WebSocketServer, WebSocket } = require('ws');
const jwt = require('jsonwebtoken');
const { peut, masquerContacts, postesAvec, DROITS_MESSAGES, DROITS_NOTIFICATIONS } = require('../services/acces');
const push = require('../services/push');
const clients = new Map();
let wss;

// Origines de navigateur autorisées (les applications mobiles et le serveur web n'envoient pas d'Origin)
const ORIGINES = (process.env.CORS_ORIGINS || process.env.FRONTEND_URL || 'http://localhost:3000')
  .split(',').map(o => o.trim()).filter(Boolean);
const MAX_CONNEXIONS_PAR_UTILISATEUR = 5;
const PROTOCOLE = 'matamani';

const db = () => require('../config/database');

function init(server) {
  wss = new WebSocketServer({
    server, path: '/ws', maxPayload: 16 * 1024,
    // Une page web d'un autre site ne peut pas ouvrir de connexion
    verifyClient: ({ origin }, cb) => (!origin || ORIGINES.includes(origin) ? cb(true) : cb(false, 403, 'Origine refusée')),
    // Seul le nom neutre du protocole est renvoyé : le jeton n'est jamais répété dans la réponse
    handleProtocols: (protocoles) => (protocoles.has(PROTOCOLE) ? PROTOCOLE : false),
  });
  wss.on('connection', async (ws, req) => {
    // Sans cet écouteur, un message mal formé ou trop gros arrêterait toute l'API (la connexion est fermée par ws)
    ws.on('error', (e) => console.warn('WebSocket :', e.message));
    const url   = new URL(req.url, 'http://localhost');
    // Le jeton voyage dans l'en-tête Sec-WebSocket-Protocol, jamais dans l'adresse (qui finit dans les journaux des proxys)
    const token = (req.headers['sec-websocket-protocol'] || '').split(',').map(s => s.trim()).find(s => s !== PROTOCOLE && s.length > 40);
    if (!token) { ws.close(4001, 'Token manquant'); return; }

    let user;
    try {
      user = await require('../middleware/auth').verifierJeton(token);
    } catch (e) {
      // Base injoignable : fermeture sans refuser le jeton, l'application se reconnectera
      if (!(e instanceof jwt.JsonWebTokenError)) { ws.close(1011, 'Service indisponible'); return; }
      user = null;
    }
    if (!user) { ws.close(4002, 'Token invalide'); return; }

    ws.userId = user.id;
    ws.role = user.role;
    ws.droits = user.droits;
    ws.restaurantId = user.restaurant_id || null;
    ws.entrepriseId = user.entreprise_id || null;
    if (!clients.has(user.id)) clients.set(user.id, new Set());
    const sockets = clients.get(user.id);
    // Au-delà de la limite, la plus ancienne connexion est fermée
    while (sockets.size >= MAX_CONNEXIONS_PAR_UTILISATEUR) {
      const ancienne = sockets.values().next().value;
      sockets.delete(ancienne);
      ancienne.close(4004, 'Trop de connexions');
    }
    sockets.add(ws);

    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    ws.on('message', (raw) => {
      try { handleMessage(ws, JSON.parse(raw.toString())); } catch { /* message ignoré */ }
    });
    ws.on('close', () => {
      const set = clients.get(user.id);
      if (set) { set.delete(ws); if (set.size === 0) clients.delete(user.id); }
    });
    sendPendingNotifications(ws, user.id);
  });

  const interval = setInterval(() => {
    wss.clients.forEach(ws => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; ws.ping(); });
  }, 30000);
  wss.on('close', () => clearInterval(interval));
  return wss;
}

function sendToUser(userId, payload) {
  const set = clients.get(userId);
  if (!set) return false;
  const data = JSON.stringify(payload);
  set.forEach(ws => { if (ws.readyState === WebSocket.OPEN) ws.send(data); });
  return set.size > 0;
}

// Les messages destinés au restaurant vont aussi au personnel dont le poste est concerné
function sendToRestaurant(restaurantId, roles, payload) {
  let sent = 0;
  const data = JSON.stringify(payload);
  clients.forEach((sockets) => {
    sockets.forEach(ws => {
      if (ws.readyState === WebSocket.OPEN && ws.restaurantId == restaurantId) {
        if (roles.includes(ws.role)) { ws.send(data); sent++; }
        else if (ws.role === 'personnel' && roles.includes('restaurant') && peut(ws, ...(DROITS_MESSAGES[payload.type] || []))) {
          ws.send(payload.commande ? JSON.stringify({ ...payload, commande: masquerContacts(ws, payload.commande) }) : data); sent++;
        }
      }
    });
  });
  return sent;
}

// Livreurs partenaires dont les documents sont vérifiés (entreprise et compte actifs)
async function livreursPartenairesVerifies(enLigneSeulement = false) {
  const [rows] = await db().query(
    `SELECT u.id FROM utilisateurs u
       JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
       JOIN entreprises_livraison e ON e.id = u.entreprise_id
      WHERE u.role = 'livreur' AND u.statut = 'actif' AND e.statut = 'actif' AND lp.verification = 'verifie'
        ${enLigneSeulement ? "AND lp.statut_presence = 'en_ligne'" : ''}`
  );
  return rows.map(r => r.id);
}

// Message temps réel envoyé uniquement aux livreurs partenaires vérifiés
async function sendToPartenaires(payload) {
  const ids = await livreursPartenairesVerifies();
  ids.forEach(id => sendToUser(id, payload));
  return ids.length;
}

// Diffusion aux clients connectés (promotions, événements, disponibilité des plats)
function sendToRole(role, payload) {
  const data = JSON.stringify(payload);
  clients.forEach((sockets) => {
    sockets.forEach(ws => { if (ws.readyState === WebSocket.OPEN && ws.role === role) ws.send(data); });
  });
}

function deconnecterUtilisateur(userId) {
  const set = clients.get(userId);
  if (!set) return;
  set.forEach(ws => ws.close(4003, 'Session terminée'));
  clients.delete(userId);
}

async function sendPendingNotifications(ws, userId) {
  try {
    const [rows] = await db().query(
      'SELECT * FROM notifications WHERE destinataire_id = ? AND lue = 0 ORDER BY created_at DESC LIMIT 20',
      [userId]
    );
    if (rows.length > 0 && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'PENDING_NOTIFICATIONS', notifications: rows }));
    }
  } catch { /* la connexion reste utilisable */ }
}

function handleMessage(ws, msg) {
  if (msg.type === 'MARK_READ' && Number.isInteger(msg.notifId)) {
    db().query('UPDATE notifications SET lue = 1 WHERE id = ? AND destinataire_id = ?', [msg.notifId, ws.userId]).catch(() => {});
  } else if (msg.type === 'PING') {
    ws.send(JSON.stringify({ type: 'PONG' }));
  }
}

async function creerNotification({ destinataireId, restaurantId = null, type, titre, message, refId = null, refType = null }) {
  const [result] = await db().query(
    'INSERT INTO notifications (destinataire_id, restaurant_id, type, titre, message, ref_id, ref_type) VALUES (?, ?, ?, ?, ?, ?, ?)',
    [destinataireId, restaurantId, type, titre, message, refId, refType]
  );
  const notif = {
    id: result.insertId, destinataire_id: destinataireId, restaurant_id: restaurantId, type, titre, message,
    ref_id: refId, ref_type: refType, lue: 0, created_at: new Date().toISOString(),
  };
  sendToUser(destinataireId, { type: 'NEW_NOTIFICATION', notification: notif });
  push.envoyer(notif); // sans attendre : la réponse de l'API ne dépend pas de Google
  return notif;
}

async function notifierProprietaireRestaurant(restaurantId, payload) {
  const [[resto]] = await db().query('SELECT proprietaire_id FROM restaurants WHERE id = ?', [restaurantId]);
  if (resto) await creerNotification({ ...payload, destinataireId: resto.proprietaire_id, restaurantId });
  const postes = postesAvec(DROITS_NOTIFICATIONS[payload.refType] || []);
  if (!postes.length) return;
  const [personnel] = await db().query(
    "SELECT id FROM utilisateurs WHERE role = 'personnel' AND restaurant_id = ? AND statut = 'actif' AND poste IN (?)",
    [restaurantId, postes]
  );
  await Promise.all(personnel.map(p => creerNotification({ ...payload, destinataireId: p.id, restaurantId })));
}

async function notifierServeursRestaurant(restaurantId, payload) {
  const [serveurs] = await db().query(
    "SELECT id FROM utilisateurs WHERE role = 'serveur' AND restaurant_id = ? AND statut = 'actif'",
    [restaurantId]
  );
  await Promise.all(serveurs.map(s => creerNotification({ ...payload, destinataireId: s.id, restaurantId })));
}

async function notifierLivreursRestaurant(restaurantId, payload) {
  const [livreurs] = await db().query(
    "SELECT u.id FROM utilisateurs u JOIN livreurs_profil lp ON lp.utilisateur_id = u.id WHERE u.role = 'livreur' AND u.restaurant_id = ? AND u.statut = 'actif' AND lp.statut_presence = 'en_ligne'",
    [restaurantId]
  );
  await Promise.all(livreurs.map(l => creerNotification({ ...payload, destinataireId: l.id, restaurantId })));
}

async function notifierLivreursPartenaires(payload) {
  const ids = await livreursPartenairesVerifies(true);
  await Promise.all(ids.map(id => creerNotification({ ...payload, destinataireId: id })));
}

module.exports = {
  init, sendToUser, sendToRestaurant, sendToPartenaires, notifierLivreursPartenaires, sendToRole, deconnecterUtilisateur, creerNotification,
  notifierProprietaireRestaurant, notifierServeursRestaurant, notifierLivreursRestaurant,
};
