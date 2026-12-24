// Vérification du numéro de téléphone par SMS
//
// 1. POST /auth/sms/envoyer   { telephone, objet }          → DexNotify envoie un code
// 2. POST /auth/sms/verifier  { telephone, objet, code }    → jeton_verification (30 min, usage unique)
// 3a. POST /auth/register                 { ..., telephone, jeton_verification }
// 3b. POST /auth/mot-de-passe/reinitialiser { telephone, jeton_verification, nouveau_mot_de_passe }
//
// objet : "inscription" ou "reinitialisation"

const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const db     = require('../config/database');
const sms    = require('../services/sms');
const ws     = require('../websocket/ws_server');
const tel    = require('../utils/telephone');
const v      = require('../utils/validation');
const { ok, err, fail } = require('../utils/response');

const OBJETS = ['inscription', 'reinitialisation'];
const DELAI_RENVOI_S   = parseInt(process.env.SMS_DELAI_RENVOI, 10) || 60;   // entre deux envois au même numéro
const MAX_ENVOIS_HEURE = parseInt(process.env.SMS_MAX_PAR_HEURE, 10) || 5;   // par numéro et par objet
const MAX_ESSAIS       = 5;                                                  // codes faux avant nouvel envoi
const DUREE_JETON      = '30m';
const JETON = { issuer: 'matamani-api', audience: 'verification-telephone', algorithm: 'HS256' };

// Exigée par défaut ; SMS_VERIFICATION=false la désactive (tests uniquement)
const verificationActive = () => process.env.SMS_VERIFICATION !== 'false';

const secondesDepuis = (date) => (date ? (Date.now() - new Date(date).getTime()) / 1000 : Infinity);

exports.envoyer = async (req, res) => {
  try {
    const objet = OBJETS.includes(req.body.objet) ? req.body.objet : 'inscription';
    if (!v.mobileValide(req.body.telephone)) return err(res, v.MESSAGE_MOBILE, 400);
    const telephone = tel.normaliser(req.body.telephone);

    const [[compte]] = await db.query('SELECT id, statut FROM utilisateurs WHERE telephone = ?', [telephone]);
    if (objet === 'inscription' && compte)
      return err(res, 'Ce numéro a déjà un compte MATAMANI. Connectez-vous ou utilisez « Mot de passe oublié ».', 409);

    // Limites d'envoi : un SMS par minute, cinq par heure
    const [[ligne]] = await db.query('SELECT * FROM verifications_telephone WHERE telephone = ? AND objet = ?', [telephone, objet]);
    const attente = Math.ceil(DELAI_RENVOI_S - secondesDepuis(ligne?.dernier_envoi));
    if (attente > 0)
      return err(res, `Patientez ${attente} s avant de redemander un code.`, 429);
    const nouvelleFenetre = !ligne || secondesDepuis(ligne.fenetre_debut) > 3600;
    if (!nouvelleFenetre && ligne.envois >= MAX_ENVOIS_HEURE)
      return err(res, 'Trop de codes demandés pour ce numéro. Réessayez dans une heure.', 429);

    const reponse = { telephone, masque: tel.masquer(telephone), renvoi_dans: DELAI_RENVOI_S, expire_dans: 900 };
    const message = `Code envoyé par SMS au ${reponse.masque}.`;

    // Mot de passe oublié sur un numéro inconnu : même réponse, aucun SMS (pas de fuite, pas de coût)
    if (objet === 'reinitialisation' && (!compte || compte.statut === 'suspendu')) return ok(res, reponse, message);

    const envoi = await sms.envoyerCode(telephone, objet);

    await db.query(
      `INSERT INTO verifications_telephone (telephone, objet, envois, fenetre_debut, dernier_envoi, essais, verifie_at)
       VALUES (?, ?, 1, LOCALTIMESTAMP, LOCALTIMESTAMP, 0, NULL)
       ON CONFLICT (telephone, objet) DO UPDATE SET
         envois = CASE WHEN ?::boolean THEN 1 ELSE verifications_telephone.envois + 1 END,
         fenetre_debut = CASE WHEN ?::boolean THEN LOCALTIMESTAMP ELSE verifications_telephone.fenetre_debut END,
         dernier_envoi = LOCALTIMESTAMP, essais = 0, verifie_at = NULL`,
      [telephone, objet, nouvelleFenetre, nouvelleFenetre]
    );
    return ok(res, { ...reponse, ...(envoi.simulation ? { simulation: true } : {}) }, message);
  } catch (e) {
    if (e instanceof sms.ErreurSms) return err(res, e.message, e.status);
    return fail(res, e);
  }
};

exports.verifier = async (req, res) => {
  try {
    const objet = OBJETS.includes(req.body.objet) ? req.body.objet : 'inscription';
    const telephone = tel.normaliser(req.body.telephone);
    const code = String(req.body.code || '').replace(/\s/g, '');
    if (!telephone || !/^\d{4,8}$/.test(code)) return err(res, 'Saisissez le code reçu par SMS', 400);

    const [[ligne]] = await db.query('SELECT * FROM verifications_telephone WHERE telephone = ? AND objet = ?', [telephone, objet]);
    if (!ligne || !ligne.dernier_envoi) return err(res, 'Code incorrect ou expiré. Demandez un nouveau code.', 400);
    if (secondesDepuis(ligne.dernier_envoi) > 15 * 60) return err(res, 'Ce code a expiré. Demandez un nouveau code.', 400);
    // L'essai est compté avant la vérification : des demandes simultanées ne dépassent pas la limite
    const [essai] = await db.query('UPDATE verifications_telephone SET essais = essais + 1 WHERE id = ? AND essais < ?', [ligne.id, MAX_ESSAIS]);
    if (!essai.affectedRows) return err(res, 'Trop de codes incorrects. Demandez un nouveau code.', 429);

    let bon;
    try {
      bon = await sms.verifierCode(telephone, objet, code);
    } catch (e) {
      // Service SMS en panne : l'essai n'est pas perdu
      await db.query('UPDATE verifications_telephone SET essais = GREATEST(essais - 1, 0) WHERE id = ?', [ligne.id]);
      throw e;
    }
    if (!bon) {
      const restants = MAX_ESSAIS - ligne.essais - 1;
      return err(res, restants > 0 ? `Code incorrect. ${restants} essai(s) restant(s).` : 'Trop de codes incorrects. Demandez un nouveau code.', 400);
    }

    await db.query('UPDATE verifications_telephone SET verifie_at = LOCALTIMESTAMP WHERE id = ?', [ligne.id]);
    const jeton = jwt.sign({ typ: 'verif_tel', tel: telephone, objet, vid: ligne.id }, process.env.JWT_SECRET, { ...JETON, expiresIn: DUREE_JETON });
    return ok(res, { jeton_verification: jeton, telephone }, 'Numéro vérifié');
  } catch (e) {
    if (e instanceof sms.ErreurSms) return err(res, e.message, e.status);
    return fail(res, e);
  }
};

/**
 * Contrôle le jeton de vérification pour ce numéro et cet objet.
 * Renvoie l'id de la ligne de vérification (à consommer avec consommer()), ou null.
 */
exports.controlerJeton = async (jeton, telephone, objet) => {
  if (typeof jeton !== 'string' || !jeton) return null;
  try {
    const p = jwt.verify(jeton, process.env.JWT_SECRET, { ...JETON, algorithms: ['HS256'] });
    if (p.typ !== 'verif_tel' || p.objet !== objet || p.tel !== telephone) return null;
    const [[ligne]] = await db.query(
      'SELECT id FROM verifications_telephone WHERE id = ? AND telephone = ? AND objet = ? AND verifie_at IS NOT NULL',
      [p.vid, telephone, objet]
    );
    return ligne ? ligne.id : null;
  } catch { return null; }
};

// Usage unique : la preuve de vérification est supprimée une fois utilisée
exports.consommer = (conn, id) => conn.query('DELETE FROM verifications_telephone WHERE id = ?', [id]);

exports.verificationActive = verificationActive;

exports.reinitialiserMotDePasse = async (req, res) => {
  try {
    const telephone = tel.normaliser(req.body.telephone);
    const motDePasse = req.body.nouveau_mot_de_passe;
    if (!telephone) return err(res, v.MESSAGE_MOBILE, 400);
    if (!v.motDePasseValide(motDePasse)) return err(res, v.MESSAGE_MDP, 400);

    const verifId = await exports.controlerJeton(req.body.jeton_verification, telephone, 'reinitialisation');
    if (!verifId) return err(res, 'Vérification expirée. Recommencez la procédure.', 400);

    const [[user]] = await db.query("SELECT id, statut FROM utilisateurs WHERE telephone = ? AND statut <> 'suspendu'", [telephone]);
    if (!user) return err(res, 'Aucun compte actif pour ce numéro', 404);

    const hash = await bcrypt.hash(motDePasse, 12);
    await db.query(
      `UPDATE utilisateurs SET mot_de_passe = ?, mdp_provisoire = 0, telephone_verifie = 1, token_version = token_version + 1,
              tentatives_echouees = 0, verrouille_jusqu = NULL WHERE id = ?`,
      [hash, user.id]
    );
    await exports.consommer(db, verifId);
    ws.deconnecterUtilisateur(user.id);
    return ok(res, {}, 'Mot de passe modifié. Connectez-vous avec votre nouveau mot de passe.');
  } catch (e) { return fail(res, e); }
};
