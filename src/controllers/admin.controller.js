const path = require('path');
const bcrypt = require('bcryptjs');
const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { nomPoste } = require('../services/acces');
const { libererLivraisons, libererCommandesServeur, annulerCommandesEnAttente } = require('./commandes.controller');

exports.stats = async (req, res) => {
  try {
    const [[r]] = await db.query(
      `SELECT (SELECT COUNT(*) FROM restaurants) AS restaurants,
              (SELECT COUNT(*) FROM restaurants WHERE statut = 'en_attente') AS en_attente,
              (SELECT COUNT(*) FROM commandes) AS commandes,
              (SELECT COALESCE(SUM(montant_total), 0) FROM commandes WHERE statut <> 'annulee') AS ventes,
              (SELECT COUNT(*) FROM utilisateurs WHERE role = 'client') AS clients,
              (SELECT COUNT(*) FROM utilisateurs WHERE role = 'livreur') AS livreurs,
              (SELECT COUNT(*) FROM utilisateurs WHERE role = 'serveur') AS serveurs,
              (SELECT COUNT(*) FROM commandes WHERE DATE(created_at) = CURRENT_DATE) AS commandes_jour,
              (SELECT COUNT(*) FROM publicites WHERE statut = 'en_attente') AS pubs_en_attente`
    );
    const [parJour] = await db.query(
      `SELECT DATE(created_at) AS jour, COUNT(*) AS commandes, COALESCE(SUM(CASE WHEN statut <> 'annulee' THEN montant_total END), 0) AS ventes
         FROM commandes WHERE created_at >= (CURRENT_DATE - 13) GROUP BY DATE(created_at) ORDER BY jour`);
    const [topRestaurants] = await db.query(
      `SELECT r.nom, COUNT(c.id) AS commandes, COALESCE(SUM(CASE WHEN c.statut <> 'annulee' THEN c.montant_total END), 0) AS ventes
         FROM restaurants r LEFT JOIN commandes c ON c.restaurant_id = r.id
        GROUP BY r.id ORDER BY ventes DESC LIMIT 5`);
    const nombres = Object.fromEntries(Object.entries(r).map(([k, val]) => [k, Number(val)]));
    return ok(res, {
      ...nombres,
      par_jour: parJour.map(j => ({ ...j, commandes: Number(j.commandes), ventes: Number(j.ventes) })),
      top_restaurants: topRestaurants.map(t => ({ ...t, commandes: Number(t.commandes), ventes: Number(t.ventes) })),
    });
  } catch (e) { return fail(res, e); }
};

exports.restaurants = async (req, res) => {
  try {
    let sql = `SELECT r.*, u.email AS proprio_email, u.nom_utilisateur AS proprio_login, u.telephone AS proprio_telephone,
                      (SELECT COUNT(*) FROM commandes c WHERE c.restaurant_id = r.id) AS nb_commandes
                 FROM restaurants r JOIN utilisateurs u ON u.id = r.proprietaire_id`;
    const params = [];
    if (['actif', 'en_attente', 'suspendu'].includes(req.query.statut)) { sql += ' WHERE r.statut = ?'; params.push(req.query.statut); }
    sql += " ORDER BY array_position(ARRAY['en_attente','actif','suspendu']::varchar[], r.statut), r.created_at DESC";
    const [rows] = await db.query(sql, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

// Le restaurant et le compte de son propriétaire changent toujours ensemble : sinon un restaurant
// resterait visible des clients alors que personne ne peut plus traiter ses commandes.
async function appliquerStatutRestaurant(restaurant, statut) {
  await db.query('UPDATE restaurants SET statut = ? WHERE id = ?', [statut, restaurant.id]);
  await db.query(
    `UPDATE utilisateurs SET statut = ?${statut === 'suspendu' ? ', token_version = token_version + 1' : ''} WHERE id = ?`,
    [statut, restaurant.proprietaire_id]
  );
  if (statut === 'suspendu') {
    ws.deconnecterUtilisateur(restaurant.proprietaire_id);
    const [personnel] = await db.query("SELECT id FROM utilisateurs WHERE restaurant_id = ? AND role IN ('personnel','serveur')", [restaurant.id]);
    // Le serveur qui a encore des tables à clôturer se reconnecte aussitôt, les autres sont refusés
    personnel.forEach((p) => ws.deconnecterUtilisateur(p.id));
    await annulerCommandesEnAttente(restaurant.id);
  }
  await ws.creerNotification({
    destinataireId: restaurant.proprietaire_id, restaurantId: restaurant.id, type: 'validation_compte',
    titre: statut === 'actif' ? 'Restaurant validé' : 'Statut du restaurant modifié',
    message: statut === 'actif' ? `Votre restaurant « ${restaurant.nom} » est maintenant visible par les clients.` : `Nouveau statut : ${statut}`,
  });
}

exports.changerStatutRestaurant = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!['actif', 'en_attente', 'suspendu'].includes(statut)) return err(res, 'Statut invalide', 400);
    const [[restaurant]] = await db.query('SELECT * FROM restaurants WHERE id = ?', [v.entierPositif(req.params.id)]);
    if (!restaurant) return err(res, 'Restaurant introuvable', 404);
    await appliquerStatutRestaurant(restaurant, statut);
    return ok(res, {}, statut === 'actif' ? 'Restaurant validé' : `Restaurant ${statut}`);
  } catch (e) { return fail(res, e); }
};

exports.supprimerRestaurant = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const [[{ nb }]] = await db.query('SELECT COUNT(*) AS nb FROM commandes WHERE restaurant_id = ?', [id]);
    if (nb > 0) return err(res, 'Ce restaurant a un historique de commandes : suspendez-le plutôt que de le supprimer.', 409);
    const [[restaurant]] = await db.query('SELECT proprietaire_id FROM restaurants WHERE id = ?', [id]);
    if (!restaurant) return err(res, 'Restaurant introuvable', 404);
    await db.query('DELETE FROM reservations WHERE restaurant_id = ?', [id]);
    await db.query("DELETE FROM utilisateurs WHERE restaurant_id = ? AND role = 'personnel'", [id]);
    await db.query('DELETE FROM restaurants WHERE id = ?', [id]);
    await db.query("DELETE FROM utilisateurs WHERE id = ? AND role = 'restaurant'", [restaurant.proprietaire_id]);
    return ok(res, {}, 'Restaurant supprimé');
  } catch (e) { return fail(res, e); }
};

exports.utilisateurs = async (req, res) => {
  try {
    let sql = `SELECT u.id, u.role, u.poste, u.nom, u.nom_utilisateur, u.email, u.telephone, u.avatar, u.statut, u.created_at,
                      u.derniere_connexion, u.restaurant_id, r.nom AS restaurant_nom
                 FROM utilisateurs u LEFT JOIN restaurants r ON r.id = u.restaurant_id`;
    const params = [];
    if (['admin', 'restaurant', 'personnel', 'client', 'livreur', 'serveur'].includes(req.query.role)) { sql += ' WHERE u.role = ?'; params.push(req.query.role); }
    sql += ' ORDER BY u.created_at DESC LIMIT 1000';
    const [rows] = await db.query(sql, params);
    return ok(res, rows.map((u) => ({ ...u, poste_nom: nomPoste(u.poste) })));
  } catch (e) { return fail(res, e); }
};

exports.changerStatutUtilisateur = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!['actif', 'suspendu'].includes(statut)) return err(res, 'Statut invalide', 400);
    const id = v.entierPositif(req.params.id);
    if (id === req.user.id) return err(res, 'Vous ne pouvez pas modifier votre propre compte', 400);
    const [[cible]] = await db.query('SELECT role, nom_utilisateur FROM utilisateurs WHERE id = ?', [id]);
    if (!cible) return err(res, 'Utilisateur introuvable', 404);
    if (cible.role === 'admin') return err(res, "Le statut d'un administrateur ne peut pas être modifié ici", 403);
    if (cible.nom_utilisateur.startsWith('supprime-')) return err(res, 'Ce compte a été supprimé par son titulaire', 409);
    if (cible.role === 'restaurant') {
      const [[restaurant]] = await db.query('SELECT * FROM restaurants WHERE proprietaire_id = ?', [id]);
      if (restaurant) {
        await appliquerStatutRestaurant(restaurant, statut);
        return ok(res, {}, 'Statut mis à jour');
      }
    }
    await db.query(
      `UPDATE utilisateurs SET statut = ?${statut === 'suspendu' ? ', token_version = token_version + 1' : ''} WHERE id = ?`,
      [statut, id]
    );
    if (statut === 'suspendu') {
      ws.deconnecterUtilisateur(id);
      if (cible.role === 'livreur') await libererLivraisons(id);
      if (cible.role === 'serveur') await libererCommandesServeur(id);
    }
    return ok(res, {}, 'Statut mis à jour');
  } catch (e) { return fail(res, e); }
};

exports.commandes = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.id, c.type, c.statut, c.montant_total, c.created_at, r.nom AS restaurant, u.nom AS client
         FROM commandes c JOIN restaurants r ON r.id = c.restaurant_id JOIN utilisateurs u ON u.id = c.client_id
        ORDER BY c.created_at DESC LIMIT 200`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.livreurs = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT u.id, u.nom, u.nom_utilisateur, u.email, u.telephone, u.avatar, u.statut, lp.vehicule, lp.immatriculation,
              lp.statut_presence, lp.note_moyenne, lp.total_livraisons, r.nom AS restaurant_nom,
              u.entreprise_id, e.nom AS entreprise_nom, lp.verification, lp.matricule
         FROM utilisateurs u JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
         LEFT JOIN restaurants r ON r.id = u.restaurant_id
         LEFT JOIN entreprises_livraison e ON e.id = u.entreprise_id
        WHERE u.role = 'livreur' ORDER BY u.created_at DESC`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.publicites = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT p.*, r.nom AS restaurant_nom FROM publicites p JOIN restaurants r ON r.id = p.restaurant_id
        ORDER BY array_position(ARRAY['en_attente','active','expiree','rejetee']::varchar[], p.statut), p.created_at DESC`);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.changerStatutPub = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!['active', 'en_attente', 'expiree', 'rejetee'].includes(statut)) return err(res, 'Statut invalide', 400);
    await db.query('UPDATE publicites SET statut = ? WHERE id = ?', [statut, v.entierPositif(req.params.id)]);
    return ok(res, {}, 'Publicité mise à jour');
  } catch (e) { return fail(res, e); }
};

// ── Entreprises de livraison partenaires ──────────────────────────────────
exports.entreprises = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT e.id, e.nom, e.telephone, e.email, e.adresse, e.statut, e.created_at,
              (SELECT COUNT(*) FROM utilisateurs u WHERE u.entreprise_id = e.id AND u.role = 'livreur') AS nb_livreurs,
              (SELECT COUNT(*) FROM commandes c JOIN utilisateurs u ON u.id = c.livreur_id
                WHERE u.entreprise_id = e.id AND c.statut = 'livree') AS nb_livraisons
         FROM entreprises_livraison e ORDER BY e.created_at DESC`);
    return ok(res, rows.map(r => ({ ...r, nb_livreurs: Number(r.nb_livreurs), nb_livraisons: Number(r.nb_livraisons) })));
  } catch (e) { return fail(res, e); }
};

exports.creerEntreprise = async (req, res) => {
  try {
    const nom = v.texte(req.body.nom, 150);
    const telephone = v.telephone(req.body.telephone);
    const email = v.texte(req.body.email, 150).toLowerCase() || null;
    const adresse = v.texte(req.body.adresse, 255) || null;
    if (nom.length < 2) return err(res, "Le nom de l'entreprise est requis", 400);
    if (!v.telephoneValide(telephone)) return err(res, 'Numéro de téléphone invalide', 400);
    if (email && !v.emailValide(email)) return err(res, 'Adresse email invalide', 400);
    const [[existe]] = await db.query('SELECT id FROM entreprises_livraison WHERE nom = ?', [nom]);
    if (existe) return err(res, 'Une entreprise porte déjà ce nom', 409);
    const [result] = await db.query(
      'INSERT INTO entreprises_livraison (nom, telephone, email, adresse) VALUES (?, ?, ?, ?)',
      [nom, telephone, email, adresse]
    );
    return ok(res, { id: result.insertId }, 'Entreprise de livraison ajoutée', 201);
  } catch (e) { return fail(res, e); }
};

exports.changerStatutEntreprise = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!['actif', 'suspendu'].includes(statut)) return err(res, 'Statut invalide', 400);
    const id = v.entierPositif(req.params.id);
    const [[entreprise]] = id ? await db.query('SELECT id FROM entreprises_livraison WHERE id = ?', [id]) : [[null]];
    if (!entreprise) return err(res, 'Entreprise introuvable', 404);
    await db.query('UPDATE entreprises_livraison SET statut = ? WHERE id = ?', [statut, id]);
    if (statut === 'suspendu') {
      // Les sessions de tous les livreurs de l'entreprise sont fermées immédiatement
      const [livreurs] = await db.query('SELECT id FROM utilisateurs WHERE entreprise_id = ?', [id]);
      await db.query('UPDATE utilisateurs SET token_version = token_version + 1 WHERE entreprise_id = ?', [id]);
      livreurs.forEach(l => ws.deconnecterUtilisateur(l.id));
      for (const l of livreurs) await libererLivraisons(l.id);
    }
    return ok(res, {}, 'Entreprise mise à jour');
  } catch (e) { return fail(res, e); }
};

// Compte livreur créé par l'administration pour une entreprise partenaire (actif tout de suite)
exports.creerLivreurEntreprise = async (req, res) => {
  try {
    const entrepriseId = v.entierPositif(req.params.id);
    const [[entreprise]] = entrepriseId
      ? await db.query('SELECT id, nom FROM entreprises_livraison WHERE id = ?', [entrepriseId]) : [[null]];
    if (!entreprise) return err(res, 'Entreprise introuvable', 404);

    const nom = v.texte(req.body.nom, 100);
    const nomUtilisateur = v.nomUtilisateur(req.body.nom_utilisateur);
    const telephone = v.telephone(req.body.telephone);
    const email = v.texte(req.body.email, 150).toLowerCase() || null;
    const motDePasse = typeof req.body.mot_de_passe === 'string' ? req.body.mot_de_passe : '';
    if (nom.length < 2) return err(res, 'Le nom est requis', 400);
    if (!v.nomUtilisateurValide(nomUtilisateur))
      return err(res, "Nom d'utilisateur invalide : 3 à 30 caractères (lettres minuscules, chiffres, . _ -)", 400);
    if (!v.telephoneValide(telephone)) return err(res, 'Numéro de téléphone invalide', 400);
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

    const vehicule = ['moto', 'velo', 'voiture', 'tricycle'].includes(req.body.vehicule) ? req.body.vehicule : 'moto';
    const hash = await bcrypt.hash(motDePasse, 12);
    const conn = await db.getConnection();
    let newId;
    try {
      await conn.beginTransaction();
      const [result] = await conn.query(
        `INSERT INTO utilisateurs (role, nom, nom_utilisateur, email, telephone, mot_de_passe, statut, entreprise_id, mdp_provisoire)
         VALUES ('livreur', ?, ?, ?, ?, ?, 'actif', ?, 1)`,
        [nom, nomUtilisateur, email, telephone, hash, entreprise.id]
      );
      newId = result.insertId;
      await conn.query(
        'INSERT INTO livreurs_profil (utilisateur_id, vehicule, immatriculation) VALUES (?, ?, ?)',
        [newId, vehicule, v.texte(req.body.immatriculation, 50) || null]
      );
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }
    return ok(res, { id: newId }, `Livreur ajouté à ${entreprise.nom}`, 201);
  } catch (e) { return fail(res, e); }
};

// ── Vérification des livreurs partenaires ─────────────────────────────────
const TYPES_DOCUMENTS = { piece: 'document_id', plaque: 'photo_plaque', vehicule: 'photo_vehicule' };

async function chargerLivreurPartenaire(id) {
  const [[l]] = await db.query(
    `SELECT u.id, u.nom, u.nom_utilisateur, u.telephone, u.email, u.avatar, u.statut, e.nom AS entreprise_nom,
            lp.vehicule, lp.immatriculation, lp.matricule, lp.verification, lp.motif_refus, lp.verifie_at,
            lp.document_id, lp.photo_plaque, lp.photo_vehicule
       FROM utilisateurs u
       JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
       JOIN entreprises_livraison e ON e.id = u.entreprise_id
      WHERE u.id = ? AND u.role = 'livreur'`, [id]);
  return l || null;
}

exports.verificationLivreur = async (req, res) => {
  try {
    const l = await chargerLivreurPartenaire(v.entierPositif(req.params.id));
    if (!l) return err(res, 'Livreur introuvable', 404);
    const { document_id, photo_plaque, photo_vehicule, ...infos } = l;
    return ok(res, { ...infos, docs_fournis: { piece: !!document_id, plaque: !!photo_plaque, vehicule: !!photo_vehicule } });
  } catch (e) { return fail(res, e); }
};

// Les documents ne sont jamais publics : ils sont servis ici, à l'administration seulement
exports.documentLivreur = async (req, res) => {
  try {
    const colonne = TYPES_DOCUMENTS[req.params.type];
    if (!colonne) return err(res, 'Type de document invalide', 400);
    const l = await chargerLivreurPartenaire(v.entierPositif(req.params.id));
    if (!l || !l[colonne]) return err(res, 'Document introuvable', 404);
    const { TYPES, lirePrive } = require('../services/fichiers');
    const contenu = await lirePrive(l[colonne]);
    if (!contenu) return err(res, 'Document introuvable', 404);
    res.set({
      'Content-Type': TYPES[path.extname(l[colonne]).toLowerCase()] || 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    });
    return res.send(contenu);
  } catch (e) { return fail(res, e); }
};

exports.decisionVerification = async (req, res) => {
  try {
    const { statut } = req.body;
    const motif = v.texte(req.body.motif, 255);
    if (!['verifie', 'refuse'].includes(statut)) return err(res, 'Décision invalide', 400);
    if (statut === 'refuse' && motif.length < 3) return err(res, 'Indiquez le motif du refus', 400);
    const l = await chargerLivreurPartenaire(v.entierPositif(req.params.id));
    if (!l) return err(res, 'Livreur introuvable', 404);
    if (statut === 'verifie' && (!l.document_id || !l.photo_plaque || !l.photo_vehicule || !l.matricule))
      return err(res, "Le livreur n'a pas fourni tous ses documents", 400);
    await db.query(
      `UPDATE livreurs_profil SET verification = ?, motif_refus = ?, verifie_at = LOCALTIMESTAMP, verifie_par = ? WHERE utilisateur_id = ?`,
      [statut, statut === 'refuse' ? motif : null, req.user.id, l.id]
    );
    await ws.creerNotification({
      destinataireId: l.id, type: 'validation_compte',
      titre: statut === 'verifie' ? 'Compte vérifié' : 'Documents refusés',
      message: statut === 'verifie' ? 'Votre compte est vérifié : vous pouvez maintenant prendre des livraisons.' : `Motif : ${motif}. Corrigez vos documents puis renvoyez-les.`,
      refId: l.id, refType: 'utilisateur',
    });
    return ok(res, {}, statut === 'verifie' ? 'Livreur vérifié' : 'Documents refusés');
  } catch (e) { return fail(res, e); }
};
