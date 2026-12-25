// Comptes du personnel d'un restaurant : créés et gérés par son propriétaire uniquement.
// Le serveur garde son propre rôle : il travaille sur l'application mobile, les autres postes sur le site.
const bcrypt = require('bcryptjs');
const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { POSTES, posteValide, nomPoste } = require('../services/acces');

const membreDuRestaurant = async (req, roles = ['personnel']) => {
  const id = v.entierPositif(req.params.userId);
  if (!id || !req.user.restaurant_id) return null;
  const [[m]] = await db.query("SELECT id, nom, poste, statut FROM utilisateurs WHERE id = ? AND restaurant_id = ? AND role IN (?) AND nom_utilisateur NOT LIKE 'supprime-%'",
    [id, req.user.restaurant_id, roles]);
  return m || null;
};

exports.postes = (req, res) =>
  ok(res, Object.entries(POSTES).map(([id, p]) => ({ id, nom: p.nom, description: p.description, droits: p.droits })));

exports.liste = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT id, nom, nom_utilisateur, email, telephone, avatar, statut, poste, mdp_provisoire, derniere_connexion, created_at
         FROM utilisateurs WHERE restaurant_id = ? AND role = 'personnel' ORDER BY statut, nom`, [req.user.restaurant_id]);
    return ok(res, rows.map((m) => ({ ...m, mdp_provisoire: !!m.mdp_provisoire, poste_nom: nomPoste(m.poste) })));
  } catch (e) { return fail(res, e); }
};

exports.creer = async (req, res) => {
  try {
    if (!req.user.restaurant_id) return err(res, 'Restaurant introuvable', 404);
    const poste = req.body.poste;
    const serveur = poste === 'serveur';
    const nom = v.texte(req.body.nom, 100);
    const nomUtilisateur = v.nomUtilisateur(req.body.nom_utilisateur);
    const telephone = v.telephone(req.body.telephone);
    const email = v.texte(req.body.email, 150).toLowerCase() || null;
    const motDePasse = req.body.mot_de_passe;
    if (!serveur && !posteValide(poste)) return err(res, 'Choisissez un poste', 400);
    if (nom.length < 2) return err(res, 'Le nom est requis', 400);
    if (!v.nomUtilisateurValide(nomUtilisateur) || nomUtilisateur.startsWith('supprime-'))
      return err(res, "Nom d'utilisateur invalide : 3 à 30 caractères (lettres minuscules, chiffres, . _ -)", 400);
    if (serveur ? !v.mobileValide(telephone) : !v.telephoneValide(telephone)) return err(res, serveur ? v.MESSAGE_MOBILE : v.MESSAGE_TEL, 400);
    if (email && !v.emailValide(email)) return err(res, 'Adresse email invalide', 400);
    if (!v.motDePasseValide(motDePasse)) return err(res, v.MESSAGE_MDP, 400);

    const [[pseudoPris]] = await db.query('SELECT id FROM utilisateurs WHERE nom_utilisateur = ?', [nomUtilisateur]);
    if (pseudoPris) return err(res, "Ce nom d'utilisateur est déjà pris", 409);
    const [[telPris]] = await db.query('SELECT id FROM utilisateurs WHERE telephone = ?', [telephone]);
    if (telPris) return err(res, 'Ce numéro de téléphone est déjà utilisé', 409);
    if (email) {
      const [[emailPris]] = await db.query('SELECT id FROM utilisateurs WHERE email = ?', [email]);
      if (emailPris) return err(res, 'Cette adresse email est déjà utilisée', 409);
    }

    const [r] = await db.query(
      `INSERT INTO utilisateurs (role, poste, nom, nom_utilisateur, email, telephone, mot_de_passe, statut, restaurant_id, mdp_provisoire)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'actif', ?, 1)`,
      [serveur ? 'serveur' : 'personnel', serveur ? null : poste, nom, nomUtilisateur, email, telephone, await bcrypt.hash(motDePasse, 12), req.user.restaurant_id]
    );
    return ok(res, { id: r.insertId }, `Compte créé pour ${nom} (${serveur ? "Serveur, sur l'application mobile" : nomPoste(poste)})`, 201);
  } catch (e) { return fail(res, e); }
};

// Tout changement ferme les sessions ouvertes : les anciens droits cessent aussitôt
const appliquer = async (id, set, valeurs) => {
  await db.query(`UPDATE utilisateurs SET ${set}, token_version = token_version + 1 WHERE id = ?`, [...valeurs, id]);
  ws.deconnecterUtilisateur(id);
};

exports.changerPoste = async (req, res) => {
  try {
    if (!posteValide(req.body.poste)) return err(res, 'Choisissez un poste', 400);
    const m = await membreDuRestaurant(req);
    if (!m) return err(res, 'Compte introuvable', 404);
    await appliquer(m.id, 'poste = ?', [req.body.poste]);
    return ok(res, {}, `${m.nom} est maintenant : ${nomPoste(req.body.poste)}. Une nouvelle connexion lui sera demandée.`);
  } catch (e) { return fail(res, e); }
};

exports.changerStatut = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!['actif', 'suspendu'].includes(statut)) return err(res, 'Statut invalide', 400);
    const m = await membreDuRestaurant(req);
    if (!m) return err(res, 'Compte introuvable', 404);
    await appliquer(m.id, 'statut = ?', [statut]);
    return ok(res, {}, statut === 'actif' ? `${m.nom} peut de nouveau se connecter` : `${m.nom} n'a plus accès au restaurant`);
  } catch (e) { return fail(res, e); }
};

exports.nouveauMotDePasse = async (req, res) => {
  try {
    if (!v.motDePasseValide(req.body.mot_de_passe)) return err(res, v.MESSAGE_MDP, 400);
    const m = await membreDuRestaurant(req, ['personnel', 'serveur']);
    if (!m) return err(res, 'Compte introuvable', 404);
    await appliquer(m.id, 'mot_de_passe = ?, mdp_provisoire = 1, tentatives_echouees = 0, verrouille_jusqu = NULL',
      [await bcrypt.hash(req.body.mot_de_passe, 12)]);
    return ok(res, {}, `Mot de passe provisoire enregistré pour ${m.nom}`);
  } catch (e) { return fail(res, e); }
};

exports.supprimer = async (req, res) => {
  try {
    const m = await membreDuRestaurant(req);
    if (!m) return err(res, 'Compte introuvable', 404);
    await db.query("DELETE FROM utilisateurs WHERE id = ? AND role = 'personnel'", [m.id]);
    ws.deconnecterUtilisateur(m.id);
    return ok(res, {}, `Le compte de ${m.nom} a été supprimé`);
  } catch (e) { return fail(res, e); }
};
