// Notifications reçues même quand l'application est fermée (Firebase Cloud Messaging, gratuit)
//   https://firebase.google.com/docs/cloud-messaging/send/v1-api
//
// FIREBASE_COMPTE_SERVICE : contenu du fichier JSON de la clé privée (Firebase > Paramètres du projet >
// Comptes de service). C'est un secret. Vide : rien n'est envoyé, le reste de l'API fonctionne normalement.
const jwt = require('jsonwebtoken');
const db  = require('../config/database');

const PORTEE = 'https://www.googleapis.com/auth/firebase.messaging';
const URL_FCM = process.env.FCM_URL || 'https://fcm.googleapis.com';
const CANAL = 'matamani_alertes'; // même nom que dans MainActivity.kt
const MAX_APPAREILS = 5;
// Une livraison à prendre ou un livreur à la porte n'intéressent plus personne une heure après
const PRESSANTES = ['commande_livraison', 'livreur_arrive'];

const compte = lireCompte();
function lireCompte() {
  const brut = (process.env.FIREBASE_COMPTE_SERVICE || '').trim();
  if (!brut) return null;
  try {
    const c = JSON.parse(brut.startsWith('{') ? brut : Buffer.from(brut, 'base64').toString('utf8'));
    if (c.project_id && c.client_email && c.private_key) return { ...c, private_key: c.private_key.replace(/\\n/g, '\n') };
  } catch { /* message ci-dessous, sans jamais afficher la valeur */ }
  console.error('FIREBASE_COMPTE_SERVICE est illisible : les notifications application fermée sont désactivées');
  return null;
}
const etat = () => (compte ? 'actif' : 'non_configure');

// Jeton d'accès Google, valable une heure et gardé en mémoire
let acces = null, demande = null;
function jetonAcces() {
  if (acces && acces.expire > Date.now()) return Promise.resolve(acces.valeur);
  return (demande ??= demanderAcces().finally(() => { demande = null; }));
}
async function demanderAcces() {
  const url = compte.token_uri || 'https://oauth2.googleapis.com/token';
  const assertion = jwt.sign({ scope: PORTEE }, compte.private_key, { algorithm: 'RS256', issuer: compte.client_email, audience: url, expiresIn: 3600 });
  const r = await fetch(url, {
    method: 'POST', signal: AbortSignal.timeout(10000),
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion }),
  });
  const corps = await r.json().catch(() => ({}));
  if (!r.ok || !corps.access_token) throw new Error(`accès Google refusé (${r.status} ${corps.error || ''})`);
  acces = { valeur: corps.access_token, expire: Date.now() + ((corps.expires_in || 3600) - 120) * 1000 };
  return acces.valeur;
}

async function envoyerA(jeton, notif) {
  const message = {
    token: jeton,
    notification: { title: notif.titre, body: notif.message },
    data: { type: notif.type, notif_id: String(notif.id), ref_type: notif.ref_type || '', ref_id: notif.ref_id ? String(notif.ref_id) : '' },
    android: {
      priority: 'HIGH', ttl: PRESSANTES.includes(notif.type) ? '3600s' : '86400s',
      notification: { channel_id: CANAL, default_sound: true, tag: `matamani-${notif.id}` },
    },
  };
  const r = await fetch(`${URL_FCM}/v1/projects/${compte.project_id}/messages:send`, {
    method: 'POST', signal: AbortSignal.timeout(10000),
    headers: { Authorization: `Bearer ${await jetonAcces()}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ message }),
  });
  if (r.ok) return;
  const corps = await r.json().catch(() => ({}));
  if (r.status === 401) acces = null;
  // Application désinstallée ou jeton remplacé : l'appareil est oublié
  if ((corps.error?.details || []).some(d => d.errorCode === 'UNREGISTERED')) return db.query('DELETE FROM appareils WHERE jeton = ?', [jeton]);
  throw new Error(`envoi refusé (${r.status} ${corps.error?.status || ''})`);
}

/** Envoie la notification aux téléphones du destinataire. N'échoue jamais : elle reste visible dans l'application. */
async function envoyer(notif) {
  if (!compte) return;
  try {
    // Un appareil ne reçoit rien après une déconnexion, un changement de mot de passe ou une suspension
    const [appareils] = await db.query(
      `SELECT a.jeton FROM appareils a JOIN utilisateurs u ON u.id = a.utilisateur_id
        WHERE a.utilisateur_id = ? AND a.token_version = u.token_version AND u.statut = 'actif'`, [notif.destinataire_id]);
    const resultats = await Promise.allSettled(appareils.map(a => envoyerA(a.jeton, notif)));
    resultats.filter(r => r.status === 'rejected').forEach(r => console.error('Notification push :', r.reason.message));
  } catch (e) { console.error('Notification push :', e.message); }
}

/** Associe le téléphone au compte connecté. Un téléphone n'appartient qu'au dernier compte ouvert dessus. */
async function enregistrer(utilisateurId, jeton) {
  await db.query(
    `INSERT INTO appareils (utilisateur_id, jeton, token_version)
     SELECT id, ?, token_version FROM utilisateurs WHERE id = ?
     ON CONFLICT (jeton) DO UPDATE SET utilisateur_id = EXCLUDED.utilisateur_id, token_version = EXCLUDED.token_version, vu_at = LOCALTIMESTAMP`,
    [jeton, utilisateurId]);
  await db.query(
    'DELETE FROM appareils WHERE utilisateur_id = ? AND id NOT IN (SELECT id FROM appareils WHERE utilisateur_id = ? ORDER BY vu_at DESC, id DESC LIMIT ?)',
    [utilisateurId, utilisateurId, MAX_APPAREILS]);
}

module.exports = { envoyer, enregistrer, etat };
