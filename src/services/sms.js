// Codes de vérification par SMS via DexNotify (https://docs.dexnotify.com)
//
// DexNotify génère le code (6 chiffres, valable 15 minutes, 5 essais), l'envoie
// et le vérifie : l'API MATAMANI ne connaît jamais le code.
//
//   POST {base}/sms/otp         { to, purpose, sender?, channel? }
//   POST {base}/sms/otp/verify  { to, purpose, code }
//   En-tête : x-api-key
//
// Sans clé DEXNOTIFY_API_KEY, hors production : mode simulation, aucun SMS n'est
// envoyé et le code est SMS_CODE_SIMULATION (affiché dans la console du serveur).

const tel = require('../utils/telephone');

const BASE = (process.env.DEXNOTIFY_BASE_URL || 'https://api.dexnotify.com/api/v1').replace(/\/$/, '');
const CLE = process.env.DEXNOTIFY_API_KEY || '';
const EXPEDITEUR = process.env.DEXNOTIFY_SENDER || '';          // vide : expéditeur par défaut de DexNotify
const CANAL = process.env.DEXNOTIFY_CHANNEL === 'whatsapp' ? 'whatsapp' : 'sms';
const PRODUCTION = process.env.NODE_ENV === 'production';
// Simulation : pas de clé, ou SMS_SIMULATION=true (pour tester l'application avec une clé de test,
// qui n'envoie aucun SMS réel). Jamais en production.
const SIMULATION = !PRODUCTION && (!CLE || process.env.SMS_SIMULATION === 'true');
const CODE_SIMULATION = process.env.SMS_CODE_SIMULATION || '123456';

// Texte inséré par DexNotify dans le SMS ("... pour <objet>") ; le même texte doit servir à la vérification
const OBJETS = {
  inscription: 'votre inscription MATAMANI',
  reinitialisation: 'changer votre mot de passe MATAMANI',
};

class ErreurSms extends Error {
  constructor(message, { status = 503, code = 'SMS_INDISPONIBLE' } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const etat = () => (SIMULATION ? 'simulation' : CLE ? (CLE.startsWith('dxn_stag_') ? 'staging' : 'production') : 'non_configure');

async function appeler(chemin, corps) {
  let reponse;
  try {
    reponse = await fetch(`${BASE}${chemin}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'x-api-key': CLE },
      body: JSON.stringify(corps),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.error('[SMS] DexNotify injoignable :', e.message);
    throw new ErreurSms("Le service SMS est momentanément indisponible. Réessayez dans quelques minutes.");
  }
  let json = null;
  try { json = await reponse.json(); } catch { json = null; }
  return { status: reponse.status, ok: reponse.ok, erreur: json?.error || null, data: json };
}

// Erreurs de configuration ou de compte DexNotify : à corriger par l'exploitant, jamais montrées telles quelles
function erreurCompte(r) {
  const code = r.erreur?.code || '';
  console.error(`[SMS] DexNotify a refusé l'envoi (HTTP ${r.status} ${code}) : ${r.erreur?.message || ''}`);
  if (r.status === 429) {
    return new ErreurSms('Trop de demandes de code. Patientez quelques minutes.', { status: 429, code: 'SMS_LIMITE' });
  }
  if (r.status === 400 && /PHONE/.test(JSON.stringify(r.erreur || {}))) {
    return new ErreurSms("Ce numéro ne peut pas recevoir de SMS. Vérifiez-le.", { status: 400, code: 'NUMERO_REFUSE' });
  }
  return new ErreurSms("L'envoi du SMS a échoué. Réessayez plus tard ou contactez le support.");
}

/** Envoie un code de vérification au numéro. Lève ErreurSms en cas d'échec. */
async function envoyerCode(telephone, objet) {
  const to = tel.international(telephone);
  if (!to) throw new ErreurSms('Numéro invalide', { status: 400, code: 'NUMERO_INVALIDE' });
  const purpose = OBJETS[objet];
  if (!purpose) throw new Error(`Objet de vérification inconnu : ${objet}`);

  if (SIMULATION) {
    console.log(`[SMS simulation] Code pour ${to} (${objet}) : ${CODE_SIMULATION}`);
    return { simulation: true };
  }
  if (!CLE) throw new ErreurSms("L'envoi de SMS n'est pas configuré sur le serveur.");

  const corps = { to, purpose, channel: CANAL };
  if (EXPEDITEUR) corps.sender = EXPEDITEUR;
  const r = await appeler('/sms/otp', corps);
  if (!r.ok) throw erreurCompte(r);
  return { simulation: false };
}

/** true si le code est bon (il est alors consommé chez DexNotify), false sinon. */
async function verifierCode(telephone, objet, code) {
  const to = tel.international(telephone);
  const purpose = OBJETS[objet];
  if (!to || !purpose || !/^\d{4,8}$/.test(String(code || ''))) return false;

  if (SIMULATION) return String(code) === CODE_SIMULATION;
  if (!CLE) throw new ErreurSms("L'envoi de SMS n'est pas configuré sur le serveur.");

  const r = await appeler('/sms/otp/verify', { to, purpose, code: String(code) });
  if (r.ok) return true;
  // Code faux, expiré, déjà utilisé ou essais épuisés : DexNotify répond par une erreur 4xx identique
  if ([400, 404, 409, 410, 422].includes(r.status)) return false;
  throw erreurCompte(r);
}

module.exports = { envoyerCode, verifierCode, ErreurSms, etat, OBJETS };
