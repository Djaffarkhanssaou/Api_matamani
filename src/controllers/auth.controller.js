const bcrypt = require('bcryptjs');
const jwt    = require('jsonwebtoken');
const fs     = require('fs');
const db     = require('../config/database');
const ws     = require('../websocket/ws_server');
const { JWT_OPTIONS, serveurAutorise } = require('../middleware/auth');
const { cheminPublic, effacerPrive, effacerEnvoi } = require('../middleware/upload');
const { photoRestaurant } = require('../services/photos');
const fichiersBase = require('../services/fichiers');
const { ok, err, fail } = require('../utils/response');
const journal = require('../services/journal');
const push = require('../services/push');
const v = require('../utils/validation');
const tel = require('../utils/telephone');
const verification = require('./verification.controller');
const { libererCommandesServeur } = require('./commandes.controller');
const { nomPoste, droitsDuPoste } = require('../services/acces');

const BCRYPT_COUT     = 12;
const MAX_TENTATIVES  = 5;
const DUREE_BLOCAGE_MIN = 15;
// Hash factice : le temps de réponse est le même que le compte existe ou non
const HASH_FACTICE = bcrypt.hashSync('matamani-compte-inexistant', BCRYPT_COUT);

const makeToken = (user) => jwt.sign(
  { id: user.id, role: user.role, tv: user.token_version || 0 },
  process.env.JWT_SECRET,
  { expiresIn: process.env.JWT_EXPIRES_IN || '7d', algorithm: 'HS256', issuer: JWT_OPTIONS.issuer }
);

const profilPublic = (u) => ({
  id: u.id,
  role: u.role,
  nom: u.nom,
  nom_utilisateur: u.nom_utilisateur,
  email: u.email || null,
  telephone: u.telephone,
  avatar: u.avatar || null,
  statut: u.statut,
  restaurant_id: u.restaurant_id || null,
  restaurant_nom: u.restaurant_nom || null,
  entreprise_id: u.entreprise_id || null,
  entreprise_nom: u.entreprise_nom || null,
  mot_de_passe_provisoire: !!u.mdp_provisoire,
  ...(u.role === 'personnel' ? { poste: u.poste, poste_nom: nomPoste(u.poste), droits: droitsDuPoste(u.poste) } : {}),
  ...(u.role === 'livreur' ? {
    verification: u.verification || null,
    motif_refus: u.motif_refus || null,
    matricule: u.matricule || null,
    immatriculation: u.immatriculation || null,
    vehicule: u.vehicule || null,
    docs_fournis: { piece: !!u.document_id, plaque: !!u.photo_plaque, vehicule: !!u.photo_vehicule },
  } : {}),
});

const supprimerFichiers = effacerEnvoi;

// Contrôles communs à toutes les inscriptions.
// mobile : les comptes de l'application reçoivent leurs codes par SMS, un numéro mobile est exigé.
async function validerIdentite(body, { mobile = true } = {}) {
  const nom = v.texte(body.nom, 100);
  const nomUtilisateur = v.nomUtilisateur(body.nom_utilisateur);
  const telephone = v.telephone(body.telephone);
  const email = v.texte(body.email, 150).toLowerCase() || null;
  const motDePasse = typeof body.mot_de_passe === 'string' ? body.mot_de_passe : '';

  if (nom.length < 2) return { erreur: 'Le nom est requis' };
  if (!v.nomUtilisateurValide(nomUtilisateur))
    return { erreur: "Nom d'utilisateur invalide : 3 à 30 caractères (lettres minuscules, chiffres, . _ -)" };
  if (mobile ? !v.mobileValide(telephone) : !v.telephoneValide(telephone))
    return { erreur: mobile ? v.MESSAGE_MOBILE : v.MESSAGE_TEL };
  if (email && !v.emailValide(email)) return { erreur: 'Adresse email invalide' };
  if (!v.motDePasseValide(motDePasse)) return { erreur: v.MESSAGE_MDP };

  const [[pseudoPris]] = await db.query('SELECT id FROM utilisateurs WHERE nom_utilisateur = ?', [nomUtilisateur]);
  if (pseudoPris) return { erreur: "Ce nom d'utilisateur est déjà pris", code: 409 };
  const [[telPris]] = await db.query('SELECT id FROM utilisateurs WHERE telephone = ?', [telephone]);
  if (telPris) return { erreur: 'Ce numéro a déjà un compte MATAMANI. Connectez-vous ou utilisez « Mot de passe oublié ».', code: 409 };
  if (email) {
    const [[emailPris]] = await db.query('SELECT id FROM utilisateurs WHERE email = ?', [email]);
    if (emailPris) return { erreur: 'Cette adresse email est déjà utilisée', code: 409 };
  }
  return { nom, nomUtilisateur, telephone, email, motDePasse };
}

exports.login = async (req, res) => {
  try {
    // "nom_utilisateur" est le champ attendu ; "identifiant" et "email" restent acceptés
    const identifiant = v.texte(req.body.nom_utilisateur || req.body.identifiant || req.body.email, 150).toLowerCase();
    const motDePasse = typeof req.body.mot_de_passe === 'string' ? req.body.mot_de_passe : '';
    if (!identifiant || !motDePasse) return err(res, "Identifiant et mot de passe requis", 400);
    // L'identifiant peut être le nom d'utilisateur, l'email ou le numéro de téléphone
    const telephoneSaisi = tel.estValide(identifiant) ? tel.normaliser(identifiant) : null;

    const [[user]] = await db.query(
      `SELECT u.*, r.id AS rest_id, r.nom AS rest_nom, r2.nom AS resto_attache, r2.statut AS resto_statut,
              e.nom AS entreprise_nom, e.statut AS entreprise_statut,
              lp.verification, lp.motif_refus, lp.matricule, lp.immatriculation, lp.vehicule,
              lp.document_id, lp.photo_plaque, lp.photo_vehicule
         FROM utilisateurs u
         LEFT JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
         LEFT JOIN restaurants r  ON r.proprietaire_id = u.id
         LEFT JOIN restaurants r2 ON r2.id = u.restaurant_id
         LEFT JOIN entreprises_livraison e ON e.id = u.entreprise_id
        WHERE ${telephoneSaisi ? 'u.telephone = ?' : 'u.nom_utilisateur = ? OR u.email = ?'}
        LIMIT 1`,
      telephoneSaisi ? [telephoneSaisi] : [identifiant, identifiant]
    );

    // L'essai est compté avant de vérifier le mot de passe, en une seule requête :
    // des tentatives simultanées ne peuvent pas dépasser la limite.
    if (user) {
      const [essai] = await db.query(
        `UPDATE utilisateurs SET
                verrouille_jusqu = CASE WHEN tentatives_echouees + 1 >= ?::int THEN LOCALTIMESTAMP + (?::int * INTERVAL '1 minute') ELSE NULL END,
                tentatives_echouees = CASE WHEN tentatives_echouees + 1 >= ?::int THEN 0 ELSE tentatives_echouees + 1 END
          WHERE id = ? AND (verrouille_jusqu IS NULL OR verrouille_jusqu <= LOCALTIMESTAMP)`,
        [MAX_TENTATIVES, DUREE_BLOCAGE_MIN, MAX_TENTATIVES, user.id]
      );
      if (!essai.affectedRows)
        return err(res, 'Trop de tentatives. Compte temporairement bloqué, réessayez dans quelques minutes.', 429);
    }

    const valide = await bcrypt.compare(motDePasse, user ? user.mot_de_passe : HASH_FACTICE);
    if (user && !valide) journal.connexion(user, false);
    if (!user || !valide) return err(res, 'Identifiant ou mot de passe incorrect', 401);
    await db.query('UPDATE utilisateurs SET tentatives_echouees = 0, verrouille_jusqu = NULL WHERE id = ?', [user.id]);

    if (user.statut === 'en_attente') return err(res, 'Votre compte est en attente de validation', 403);
    if (user.statut === 'suspendu')   return err(res, 'Votre compte est suspendu. Contactez le support.', 403);
    if (user.entreprise_id && user.entreprise_statut !== 'actif')
      return err(res, 'Votre entreprise de livraison est suspendue. Contactez le support.', 403);

    if ((user.role === 'personnel' && user.resto_statut !== 'actif')
      || (user.role === 'serveur' && !(await serveurAutorise(user.id, user.resto_statut))))
      return err(res, "Ce restaurant n'est pas actif. Contactez son propriétaire.", 403);

    await db.query('UPDATE utilisateurs SET derniere_connexion = LOCALTIMESTAMP WHERE id = ?', [user.id]);

    const restaurant_id = user.role === 'restaurant' ? user.rest_id : user.restaurant_id;
    const restaurant_nom = user.role === 'restaurant' ? user.rest_nom : user.resto_attache;
    const token = makeToken(user);
    journal.connexion(user, true);
    return ok(res, { token, user: profilPublic({ ...user, restaurant_id, restaurant_nom }) }, 'Connexion réussie');
  } catch (e) { return fail(res, e); }
};

exports.register = async (req, res) => {
  try {
    const role = v.texte(req.body.role, 20);
    if (!['client', 'livreur', 'serveur'].includes(role)) { supprimerFichiers(req); return err(res, 'Type de compte invalide', 400); }

    const id = await validerIdentite(req.body);
    if (id.erreur) { supprimerFichiers(req); return err(res, id.erreur, id.code || 400); }

    // Le numéro ou l'email doit avoir été confirmé par le code reçu
    const parEmail = verification.canal() === 'email';
    let verifId = null;
    if (verification.verificationActive()) {
      verifId = await verification.controlerJeton(req.body.jeton_verification, parEmail ? id.email : id.telephone, 'inscription');
      if (!verifId) { supprimerFichiers(req); return err(res, parEmail ? 'Confirmez votre email avec le code reçu' : 'Confirmez votre numéro avec le code reçu par SMS', 400); }
    }

    let restaurantId = null;
    let restaurant = null;
    if (role !== 'client') {
      restaurantId = v.entierPositif(req.body.restaurant_id);
      if (!restaurantId) { supprimerFichiers(req); return err(res, 'Choisissez votre restaurant', 400); }
      [[restaurant]] = await db.query("SELECT id, nom, proprietaire_id FROM restaurants WHERE id = ? AND statut = 'actif'", [restaurantId]);
      if (!restaurant) { supprimerFichiers(req); return err(res, 'Restaurant introuvable', 404); }
    }

    const vehicule = ['moto', 'velo', 'voiture', 'tricycle'].includes(req.body.vehicule) ? req.body.vehicule : 'moto';
    const avatar = cheminPublic('avatars', req.files?.avatar?.[0]);
    const documentLivreur = req.files?.document?.[0]?.filename || null;

    // Les livreurs et serveurs doivent être validés par leur restaurant avant de pouvoir se connecter
    const statut = role === 'client' ? 'actif' : 'en_attente';
    const hash = await bcrypt.hash(id.motDePasse, BCRYPT_COUT);

    const conn = await db.getConnection();
    let newId;
    try {
      await conn.beginTransaction();
      const [result] = await conn.query(
        'INSERT INTO utilisateurs (role, nom, nom_utilisateur, email, telephone, telephone_verifie, email_verifie, mot_de_passe, avatar, statut, restaurant_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [role, id.nom, id.nomUtilisateur, id.email, id.telephone, verifId && !parEmail ? 1 : 0, verifId && parEmail ? 1 : 0, hash, avatar, statut, restaurantId]
      );
      newId = result.insertId;
      if (verifId) await verification.consommer(conn, verifId);
      if (role === 'livreur') {
        await conn.query(
          'INSERT INTO livreurs_profil (utilisateur_id, vehicule, immatriculation, document_id) VALUES (?, ?, ?, ?)',
          [newId, vehicule, v.texte(req.body.immatriculation, 50), documentLivreur]
        );
      }
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      supprimerFichiers(req);
      throw e;
    } finally {
      conn.release();
    }

    if (role !== 'client') {
      const libelle = role === 'livreur' ? 'livreur' : 'serveur';
      await ws.notifierProprietaireRestaurant(restaurantId, {
        type: 'validation_compte',
        titre: `Nouveau ${libelle} à valider`,
        message: `${id.nom} (${id.telephone}) souhaite rejoindre votre équipe.`,
        refId: newId, refType: 'utilisateur',
      });
      return ok(res, { en_attente: true },
        `Compte créé. ${restaurant.nom} doit valider votre inscription avant votre première connexion.`, 201);
    }

    const [[user]] = await db.query('SELECT * FROM utilisateurs WHERE id = ?', [newId]);
    return ok(res, { token: makeToken(user), user: profilPublic(user) }, 'Inscription réussie', 201);
  } catch (e) { return fail(res, e); }
};

exports.registerRestaurant = async (req, res) => {
  try {
    // Restaurant validé par l'administration : numéro fixe ou mobile accepté, sans code SMS
    const id = await validerIdentite(req.body, { mobile: false });
    if (id.erreur) { supprimerFichiers(req); return err(res, id.erreur, id.code || 400); }

    const hash = await bcrypt.hash(id.motDePasse, BCRYPT_COUT);
    const logo = cheminPublic('restaurants', req.file) || photoRestaurant(id.nom);
    const adresse = v.texte(req.body.adresse, 255);
    const description = v.texte(req.body.description, 2000);

    const conn = await db.getConnection();
    try {
      await conn.beginTransaction();
      const [userResult] = await conn.query(
        "INSERT INTO utilisateurs (role, nom, nom_utilisateur, email, telephone, mot_de_passe, statut) VALUES ('restaurant', ?, ?, ?, ?, ?, 'en_attente')",
        [id.nom, id.nomUtilisateur, id.email, id.telephone, hash]
      );
      const userId = userResult.insertId;
      const [restoResult] = await conn.query(
        "INSERT INTO restaurants (proprietaire_id, nom, description, adresse, telephone, email, logo, statut) VALUES (?, ?, ?, ?, ?, ?, ?, 'en_attente')",
        [userId, id.nom, description, adresse, id.telephone, id.email, logo]
      );
      await conn.query('UPDATE utilisateurs SET restaurant_id = ? WHERE id = ?', [restoResult.insertId, userId]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      supprimerFichiers(req);
      throw e;
    } finally {
      conn.release();
    }
    return ok(res, { en_attente: true }, 'Inscription soumise. Votre restaurant sera activé après validation.', 201);
  } catch (e) { return fail(res, e); }
};

exports.me = async (req, res) => {
  try {
    const [[user]] = await db.query(
      `SELECT u.id, u.role, u.nom, u.nom_utilisateur, u.email, u.telephone, u.avatar, u.statut,
              CASE WHEN u.role = 'restaurant' THEN r2.id ELSE u.restaurant_id END AS restaurant_id,
              COALESCE(r.nom, r2.nom) AS restaurant_nom, u.entreprise_id, e.nom AS entreprise_nom, u.mdp_provisoire, u.poste,
              lp.verification, lp.motif_refus, lp.matricule, lp.immatriculation, lp.vehicule,
              lp.document_id, lp.photo_plaque, lp.photo_vehicule
         FROM utilisateurs u
         LEFT JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
         LEFT JOIN restaurants r  ON r.id = u.restaurant_id
         LEFT JOIN restaurants r2 ON r2.proprietaire_id = u.id
         LEFT JOIN entreprises_livraison e ON e.id = u.entreprise_id
        WHERE u.id = ?`,
      [req.user.id]
    );
    if (!user) return err(res, 'Utilisateur introuvable', 404);
    return ok(res, profilPublic(user));
  } catch (e) { return fail(res, e); }
};

exports.modifierProfil = async (req, res) => {
  try {
    const updates = {};
    if (req.body.nom !== undefined) {
      const nom = v.texte(req.body.nom, 100);
      if (nom.length < 2) { supprimerFichiers(req); return err(res, 'Nom invalide', 400); }
      updates.nom = nom;
    }
    if (req.body.telephone !== undefined) {
      const numero = v.telephone(req.body.telephone);
      const mobile = !['restaurant', 'admin', 'personnel'].includes(req.user.role);
      if (mobile ? !v.mobileValide(numero) : !v.telephoneValide(numero)) {
        supprimerFichiers(req); return err(res, mobile ? v.MESSAGE_MOBILE : v.MESSAGE_TEL, 400);
      }
      const [[pris]] = await db.query('SELECT id FROM utilisateurs WHERE telephone = ? AND id <> ?', [numero, req.user.id]);
      if (pris) { supprimerFichiers(req); return err(res, 'Ce numéro est déjà utilisé', 409); }
      const [[actuel]] = await db.query('SELECT telephone FROM utilisateurs WHERE id = ?', [req.user.id]);
      if (actuel.telephone !== numero) {
        updates.telephone = numero;
        // Nouveau numéro non confirmé par SMS
        updates.telephone_verifie = 0;
      }
    }
    if (req.body.email !== undefined) {
      const email = v.texte(req.body.email, 150).toLowerCase() || null;
      if (email && !v.emailValide(email)) { supprimerFichiers(req); return err(res, 'Adresse email invalide', 400); }
      if (email) {
        const [[pris]] = await db.query('SELECT id FROM utilisateurs WHERE email = ? AND id <> ?', [email, req.user.id]);
        if (pris) { supprimerFichiers(req); return err(res, 'Cette adresse email est déjà utilisée', 409); }
      }
      const [[avant]] = await db.query('SELECT email FROM utilisateurs WHERE id = ?', [req.user.id]);
      if (avant.email !== email) {
        updates.email = email;
        updates.email_verifie = 0;
      }
    }
    if (req.file) updates.avatar = cheminPublic('avatars', req.file);
    if (!Object.keys(updates).length) return exports.me(req, res);

    const set = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE utilisateurs SET ${set} WHERE id = ?`, [...Object.values(updates), req.user.id]);
    return exports.me(req, res);
  } catch (e) { return fail(res, e); }
};

exports.changePassword = async (req, res) => {
  try {
    const { ancien_mot_de_passe, nouveau_mot_de_passe } = req.body;
    if (typeof ancien_mot_de_passe !== 'string' || !v.motDePasseValide(nouveau_mot_de_passe))
      return err(res, v.MESSAGE_MDP, 400);
    const [[user]] = await db.query('SELECT * FROM utilisateurs WHERE id = ?', [req.user.id]);
    if (!user || !(await bcrypt.compare(ancien_mot_de_passe, user.mot_de_passe)))
      return err(res, 'Ancien mot de passe incorrect', 400);
    const hash = await bcrypt.hash(nouveau_mot_de_passe, BCRYPT_COUT);
    // Incrémenter la version révoque toutes les autres sessions ouvertes
    await db.query('UPDATE utilisateurs SET mot_de_passe = ?, mdp_provisoire = 0, token_version = token_version + 1 WHERE id = ?', [hash, req.user.id]);
    const token = makeToken({ ...user, token_version: user.token_version + 1 });
    return ok(res, { token }, 'Mot de passe modifié');
  } catch (e) { return fail(res, e); }
};

exports.logout = async (req, res) => {
  try {
    await db.query('UPDATE utilisateurs SET token_version = token_version + 1 WHERE id = ?', [req.user.id]);
    ws.deconnecterUtilisateur(req.user.id);
    return ok(res, {}, 'Déconnecté');
  } catch (e) { return fail(res, e); }
};

// Téléphone à prévenir même quand l'application est fermée
exports.enregistrerAppareil = async (req, res) => {
  try {
    const jeton = typeof req.body.jeton === 'string' ? req.body.jeton : '';
    if (!/^[\w:-]{20,500}$/.test(jeton)) return err(res, 'Appareil invalide', 400);
    await push.enregistrer(req.user.id, jeton);
    return ok(res, {}, 'Appareil enregistré');
  } catch (e) { return fail(res, e); }
};

// Liste publique minimale pour l'inscription des livreurs et serveurs
exports.restaurantsInscription = async (req, res) => {
  try {
    const [rows] = await db.query("SELECT id, nom, adresse, logo FROM restaurants WHERE statut = 'actif' ORDER BY nom");
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

// Suppression du compte par son titulaire (exigée par Google Play et l'App Store).
// Les commandes restent pour la comptabilité des restaurants, mais les données personnelles sont effacées.
exports.supprimerCompte = async (req, res) => {
  try {
    if (!['client', 'livreur', 'serveur'].includes(req.user.role))
      return err(res, "Ce compte se supprime en contactant l'administration MATAMANI", 403);
    const motDePasse = typeof req.body.mot_de_passe === 'string' ? req.body.mot_de_passe : '';
    const [[user]] = await db.query('SELECT id, mot_de_passe, avatar FROM utilisateurs WHERE id = ?', [req.user.id]);
    if (!user || !(await bcrypt.compare(motDePasse, user.mot_de_passe)))
      return err(res, 'Mot de passe incorrect', 400);

    const [[enCours]] = await db.query(
      "SELECT COUNT(*) AS n FROM commandes WHERE (client_id = ? OR livreur_id = ?) AND statut NOT IN ('livree','annulee','servie')",
      [user.id, user.id]
    );
    if (enCours.n > 0) return err(res, 'Vous avez une commande en cours. Attendez sa fin avant de supprimer votre compte.', 409);

    const inutilisable = await bcrypt.hash(require('crypto').randomBytes(32).toString('hex'), 4);
    await db.query(
      `UPDATE utilisateurs SET nom = 'Compte supprimé', nom_utilisateur = ?, email = NULL, telephone = ?, avatar = NULL,
              mot_de_passe = ?, statut = 'suspendu', telephone_verifie = 0, token_version = token_version + 1
        WHERE id = ?`,
      [`supprime-${user.id}`, `supprime-${user.id}`.slice(0, 20), inutilisable, user.id]
    );
    await db.query("UPDATE reservations SET statut = 'annulee' WHERE client_id = ? AND statut IN ('en_attente','confirmee')", [user.id]);
    await db.query('DELETE FROM notifications WHERE destinataire_id = ?', [user.id]);
    await db.query('DELETE FROM appareils WHERE utilisateur_id = ?', [user.id]);
    await db.query('DELETE FROM restaurants_aimes WHERE client_id = ?', [user.id]);
    // L'historique garde ses actions, sans son nom
    await db.query("UPDATE journal_actions SET nom = 'Compte supprimé' WHERE utilisateur_id = ?", [user.id]);
    await db.query("UPDATE journal_actions SET detail = 'Compte supprimé' WHERE cible_type = 'utilisateur' AND cible_id = ?", [user.id]);
    if (user.avatar && user.avatar.startsWith('/uploads/')) {
      const { DOSSIER_PUBLIC } = require('../middleware/upload');
      const fichier = require('path').join(DOSSIER_PUBLIC, user.avatar.slice('/uploads/'.length));
      if (fichier.startsWith(DOSSIER_PUBLIC)) fs.unlink(fichier, () => {});
      await fichiersBase.supprimer(user.avatar);
    }
    // Livreur : plaque, matricule et documents privés
    const [[livreur]] = await db.query(
      'SELECT document_id, photo_plaque, photo_vehicule FROM livreurs_profil WHERE utilisateur_id = ?', [user.id]);
    if (livreur) {
      await db.query(
        `UPDATE livreurs_profil SET immatriculation = NULL, matricule = NULL, document_id = NULL, photo_plaque = NULL,
                photo_vehicule = NULL, verification = 'a_completer', motif_refus = NULL, statut_presence = 'hors_ligne'
          WHERE utilisateur_id = ?`, [user.id]);
      [livreur.document_id, livreur.photo_plaque, livreur.photo_vehicule].forEach(effacerPrive);
    }
    await libererCommandesServeur(user.id);
    ws.deconnecterUtilisateur(user.id);
    return ok(res, {}, 'Votre compte a été supprimé');
  } catch (e) { return fail(res, e); }
};
