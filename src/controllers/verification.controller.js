// Confirmation d'un compte par un code, envoyé par SMS ou par email selon CODE_CANAL
//
// 0. GET  /auth/code/canal                                         → { canal: 'sms' | 'email' }
// 1. POST /auth/code/envoyer   { telephone | email, objet }        → envoie un code
// 2. POST /auth/code/verifier  { telephone | email, objet, code }  → jeton_verification (30 min, usage unique)
// 3a. POST /auth/register                   { ..., telephone, email, jeton_verification }
// 3b. POST /auth/mot-de-passe/reinitialiser { telephone | email, jeton_verification, nouveau_mot_de_passe }
// (/auth/sms/envoyer et /auth/sms/verifier sont les anciens noms des étapes 1 et 2)
//
// objet : "inscription" ou "reinitialisation"
//   sms   : DexNotify crée et vérifie le code
//   email : l'API crée le code, l'envoie par Brevo et n'en garde que l'empreinte

const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const db     = require('../config/database');
const sms    = require('../services/sms');
const mail   = require('../services/email');
const ws     = require('../websocket/ws_server');
const tel    = require('../utils/telephone');
const v      = require('../utils/validation');
const { ok, err, fail } = require('../utils/response');

const OBJETS = ['inscription', 'reinitialisation'];
const DELAI_RENVOI_S   = parseInt(process.env.SMS_DELAI_RENVOI, 10) || 60;   // entre deux envois au même numéro
const MAX_ENVOIS_HEURE = parseInt(process.env.SMS_MAX_PAR_HEURE, 10) || 5;   // par numéro et par objet
const MAX_ESSAIS       = 5;                                                  // codes faux avant nouvel envoi
const DUREE_JETON      = '30m';
const JETON = { issuer: 'matamani-api', audience: 'verification-compte', algorithm: 'HS256' };

// Exigée par défaut ; SMS_VERIFICATION=false la désactive (tests uniquement)
const verificationActive = () => process.env.SMS_VERIFICATION !== 'false';

const secondesDepuis = (date) => (date ? (Date.now() - new Date(date).getTime()) / 1000 : Infinity);

const canal = () => (process.env.CODE_CANAL === 'email' ? 'email' : 'sms');

// "awa@exemple.sn" → "aw***@exemple.sn"
const masquerEmail = (e) => e.replace(/^(.{1,2})[^@]*/, '$1***');

const CANAUX = {
  sms: {
    table: 'verifications_telephone', colonne: 'telephone',
    lire: (body) => (v.mobileValide(body.telephone) ? tel.normaliser(body.telephone) : null),
    invalide: v.MESSAGE_MOBILE, masquer: tel.masquer, lieu: 'par SMS au',
    dejaPris: 'Ce numéro a déjà un compte MATAMANI. Connectez-vous ou utilisez « Mot de passe oublié ».',
  },
  email: {
    table: 'verifications_email', colonne: 'email',
    lire: (body) => { const e = v.texte(body.email, 150).toLowerCase(); return v.emailValide(e) ? e : null; },
    invalide: 'Saisissez une adresse email valide', masquer: masquerEmail, lieu: 'par email à',
    dejaPris: 'Cette adresse email a déjà un compte MATAMANI. Connectez-vous ou utilisez « Mot de passe oublié ».',
  },
};

exports.canal = canal;
exports.lireCanal = (req, res) => ok(res, { canal: canal() });

exports.envoyer = async (req, res) => {
  try {
    const type = canal(), c = CANAUX[type];
    const objet = OBJETS.includes(req.body.objet) ? req.body.objet : 'inscription';
    const cible = c.lire(req.body);
    if (!cible) return err(res, c.invalide, 400);

    const [[compte]] = await db.query(`SELECT id, statut FROM utilisateurs WHERE ${c.colonne} = ?`, [cible]);
    if (objet === 'inscription' && compte) return err(res, c.dejaPris, 409);

    // Limites d'envoi : un code par minute, cinq par heure. La demande est enregistrée avant l'envoi, en une
    // seule requête : des demandes simultanées n'envoient qu'un code. Un compte inconnu est compté de la même
    // façon, pour que la réponse ne révèle pas quels comptes existent.
    const code = type === 'email' ? mail.nouveauCode() : null;
    const existe = !!compte && compte.statut !== 'suspendu';
    const aEnvoyer = objet === 'inscription' || existe;
    const hash = type === 'email' && aEnvoyer ? mail.empreinte(cible, objet, code) : null;
    const t = c.table;
    const [reserve] = await db.query(
      `INSERT INTO ${t} (${c.colonne}, objet, envois, fenetre_debut, dernier_envoi, essais, verifie_at${type === 'email' ? ', code_hash' : ''})
       VALUES (?, ?, 1, LOCALTIMESTAMP, LOCALTIMESTAMP, 0, NULL${type === 'email' ? ', ?' : ''})
       ON CONFLICT (${c.colonne}, objet) DO UPDATE SET
         envois = CASE WHEN ${t}.fenetre_debut < LOCALTIMESTAMP - INTERVAL '1 hour' THEN 1 ELSE ${t}.envois + 1 END,
         fenetre_debut = CASE WHEN ${t}.fenetre_debut < LOCALTIMESTAMP - INTERVAL '1 hour' THEN LOCALTIMESTAMP ELSE ${t}.fenetre_debut END,
         dernier_envoi = LOCALTIMESTAMP, essais = 0, verifie_at = NULL${type === 'email' ? ', code_hash = EXCLUDED.code_hash' : ''}
       WHERE (${t}.dernier_envoi IS NULL OR ${t}.dernier_envoi <= LOCALTIMESTAMP - (?::int * INTERVAL '1 second'))
         AND (${t}.envois < ?::int OR ${t}.fenetre_debut < LOCALTIMESTAMP - INTERVAL '1 hour')`,
      [cible, objet, ...(type === 'email' ? [hash] : []), DELAI_RENVOI_S, MAX_ENVOIS_HEURE]
    );
    if (!reserve.affectedRows) {
      const [[ligne]] = await db.query(`SELECT dernier_envoi FROM ${t} WHERE ${c.colonne} = ? AND objet = ?`, [cible, objet]);
      const attente = Math.ceil(DELAI_RENVOI_S - secondesDepuis(ligne?.dernier_envoi));
      return err(res, attente > 0 ? `Patientez ${attente} s avant de redemander un code.` : 'Trop de codes demandés. Réessayez dans une heure.', 429);
    }

    const reponse = { canal: type, [c.colonne]: cible, masque: c.masquer(cible), renvoi_dans: DELAI_RENVOI_S, expire_dans: 900 };
    const message = `Code envoyé ${c.lieu} ${reponse.masque}.`;
    // Mot de passe oublié sur un compte inconnu : même réponse, rien n'est envoyé (pas de fuite, pas de coût)
    if (!aEnvoyer) return ok(res, reponse, message);

    let envoi;
    try {
      envoi = type === 'email' ? await mail.envoyerCode(cible, objet, code) : await sms.envoyerCode(cible, objet);
    } catch (e) {
      // L'envoi a échoué : la personne peut réessayer tout de suite
      await db.query(`UPDATE ${t} SET dernier_envoi = NULL, envois = GREATEST(envois - 1, 0) WHERE ${c.colonne} = ? AND objet = ?`, [cible, objet]);
      throw e;
    }
    return ok(res, { ...reponse, ...(envoi.simulation ? { simulation: true } : {}) }, message);
  } catch (e) {
    if (e instanceof sms.ErreurSms) return err(res, e.message, e.status);
    return fail(res, e);
  }
};

exports.verifier = async (req, res) => {
  try {
    const type = canal(), c = CANAUX[type], t = c.table;
    const objet = OBJETS.includes(req.body.objet) ? req.body.objet : 'inscription';
    const cible = c.lire(req.body);
    const code = String(req.body.code || '').replace(/\s/g, '');
    if (!cible || !/^\d{4,8}$/.test(code)) return err(res, `Saisissez le code reçu par ${type === 'email' ? 'email' : 'SMS'}`, 400);

    const [[ligne]] = await db.query(`SELECT * FROM ${t} WHERE ${c.colonne} = ? AND objet = ?`, [cible, objet]);
    if (!ligne || !ligne.dernier_envoi) return err(res, 'Code incorrect ou expiré. Demandez un nouveau code.', 400);
    if (secondesDepuis(ligne.dernier_envoi) > 15 * 60) return err(res, 'Ce code a expiré. Demandez un nouveau code.', 400);
    // L'essai est compté avant la vérification : des demandes simultanées ne dépassent pas la limite
    const [essai] = await db.query(`UPDATE ${t} SET essais = essais + 1 WHERE id = ? AND essais < ?`, [ligne.id, MAX_ESSAIS]);
    if (!essai.affectedRows) return err(res, 'Trop de codes incorrects. Demandez un nouveau code.', 429);

    let bon;
    try {
      bon = type === 'email' ? mail.memeEmpreinte(ligne.code_hash, mail.empreinte(cible, objet, code)) : await sms.verifierCode(cible, objet, code);
    } catch (e) {
      // Service SMS en panne : l'essai n'est pas perdu
      await db.query(`UPDATE ${t} SET essais = GREATEST(essais - 1, 0) WHERE id = ?`, [ligne.id]);
      throw e;
    }
    if (!bon) {
      const restants = MAX_ESSAIS - ligne.essais - 1;
      return err(res, restants > 0 ? `Code incorrect. ${restants} essai(s) restant(s).` : 'Trop de codes incorrects. Demandez un nouveau code.', 400);
    }

    // Le code email ne sert qu'une fois (chez DexNotify, le code SMS est déjà consommé)
    const [valide] = await db.query(
      type === 'email'
        ? `UPDATE ${t} SET verifie_at = LOCALTIMESTAMP, code_hash = NULL WHERE id = ? AND code_hash = ?`
        : `UPDATE ${t} SET verifie_at = LOCALTIMESTAMP WHERE id = ?`,
      type === 'email' ? [ligne.id, ligne.code_hash] : [ligne.id]);
    if (!valide.affectedRows) return err(res, 'Code incorrect ou expiré. Demandez un nouveau code.', 400);
    const jeton = jwt.sign({ typ: 'verif', canal: type, cible, objet, vid: ligne.id }, process.env.JWT_SECRET, { ...JETON, expiresIn: DUREE_JETON });
    return ok(res, { canal: type, jeton_verification: jeton, [c.colonne]: cible }, type === 'email' ? 'Email vérifié' : 'Numéro vérifié');
  } catch (e) {
    if (e instanceof sms.ErreurSms) return err(res, e.message, e.status);
    return fail(res, e);
  }
};

/**
 * Contrôle le jeton de vérification pour ce numéro (ou cet email) et cet objet.
 * Renvoie l'id de la ligne de vérification (à consommer avec consommer()), ou null.
 */
exports.controlerJeton = async (jeton, cible, objet) => {
  if (typeof jeton !== 'string' || !jeton || !cible) return null;
  try {
    const type = canal(), c = CANAUX[type];
    const p = jwt.verify(jeton, process.env.JWT_SECRET, { ...JETON, algorithms: ['HS256'] });
    if (p.typ !== 'verif' || p.canal !== type || p.objet !== objet || p.cible !== cible) return null;
    const [[ligne]] = await db.query(
      `SELECT id FROM ${c.table} WHERE id = ? AND ${c.colonne} = ? AND objet = ? AND verifie_at IS NOT NULL`,
      [p.vid, cible, objet]
    );
    return ligne ? ligne.id : null;
  } catch { return null; }
};

// Usage unique : la preuve de vérification est supprimée une fois utilisée
exports.consommer = (conn, id) => conn.query(`DELETE FROM ${CANAUX[canal()].table} WHERE id = ?`, [id]);

exports.verificationActive = verificationActive;

exports.reinitialiserMotDePasse = async (req, res) => {
  try {
    const type = canal(), c = CANAUX[type];
    const cible = c.lire(req.body);
    const motDePasse = req.body.nouveau_mot_de_passe;
    if (!cible) return err(res, c.invalide, 400);
    if (!v.motDePasseValide(motDePasse)) return err(res, v.MESSAGE_MDP, 400);

    const verifId = await exports.controlerJeton(req.body.jeton_verification, cible, 'reinitialisation');
    if (!verifId) return err(res, 'Vérification expirée. Recommencez la procédure.', 400);

    const [[user]] = await db.query(`SELECT id, statut FROM utilisateurs WHERE ${c.colonne} = ? AND statut <> 'suspendu'`, [cible]);
    if (!user) return err(res, 'Aucun compte actif', 404);

    const hash = await bcrypt.hash(motDePasse, 12);
    await db.query(
      `UPDATE utilisateurs SET mot_de_passe = ?, mdp_provisoire = 0, ${type === 'email' ? 'email_verifie' : 'telephone_verifie'} = 1, token_version = token_version + 1,
              tentatives_echouees = 0, verrouille_jusqu = NULL WHERE id = ?`,
      [hash, user.id]
    );
    await exports.consommer(db, verifId);
    ws.deconnecterUtilisateur(user.id);
    return ok(res, {}, 'Mot de passe modifié. Connectez-vous avec votre nouveau mot de passe.');
  } catch (e) { return fail(res, e); }
};
