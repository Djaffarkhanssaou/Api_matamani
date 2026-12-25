const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { cheminPublic } = require('../middleware/upload');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { peut } = require('../services/acces');
const { illustrer, credits } = require('../services/photos');

const { FRAIS_LIVRAISON, libererLivraisons, libererCommandesServeur } = require('./commandes.controller');

const CATEGORIES = ['Plats', 'Entrées', 'Boissons', 'Desserts', 'Accompagnements', 'Snacks', 'Pizza'];
const COLONNES_PUBLIQUES = `r.id, r.nom, r.description, r.adresse, r.telephone, r.logo, r.latitude, r.longitude,
  r.note_moyenne, r.statut, r.abonnement`;

exports.liste = async (req, res) => {
  try {
    const { limit, offset, page } = v.pagination(req.query, 20, 50);
    const search = v.texte(req.query.search, 100);
    let where = "WHERE r.statut = 'actif'";
    const params = [];
    if (search) {
      where += " AND (r.nom ILIKE ? OR r.adresse ILIKE ? OR EXISTS (SELECT 1 FROM menus mm WHERE mm.restaurant_id = r.id AND mm.statut = 'actif' AND mm.nom ILIKE ?))";
      const motif = `%${search.replace(/[%_\\]/g, '\\$&')}%`;
      params.push(motif, motif, motif);
    }
    const [rows] = await db.query(
      `SELECT ${COLONNES_PUBLIQUES},
              (SELECT COUNT(*) FROM menus m WHERE m.restaurant_id = r.id AND m.statut = 'actif') AS nb_plats,
              (SELECT COUNT(*) FROM avis a WHERE a.restaurant_id = r.id) AS nb_avis,
              (SELECT string_agg(DISTINCT m2.categorie, ',') FROM menus m2 WHERE m2.restaurant_id = r.id AND m2.statut = 'actif') AS categories
         FROM restaurants r ${where}
        ORDER BY (r.abonnement = 'premium') DESC, r.note_moyenne DESC, r.nom
        LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM restaurants r ${where}`, params);
    return ok(res, { restaurants: rows, total, page, limit });
  } catch (e) { return fail(res, e); }
};

exports.creditsPhotos = (req, res) => ok(res, credits);

exports.detail = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const [[restaurant]] = id
      ? await db.query(
        `SELECT ${COLONNES_PUBLIQUES}, (SELECT COUNT(*) FROM avis a WHERE a.restaurant_id = r.id) AS nb_avis
           FROM restaurants r WHERE r.id = ? AND r.statut = 'actif'`, [id])
      : [[null]];
    if (!restaurant) return err(res, 'Restaurant introuvable', 404);
    const [menus] = await db.query("SELECT id, restaurant_id, nom, description, categorie, prix, image, statut FROM menus WHERE restaurant_id = ? AND statut = 'actif' ORDER BY categorie, nom", [id]);
    const [tables] = await db.query('SELECT id, numero, capacite, statut FROM tables_restaurant WHERE restaurant_id = ? ORDER BY numero', [id]);
    // L'application affiche ces frais avant validation : même valeur que celle facturée
    return ok(res, { restaurant, menus: illustrer(menus), tables, frais_livraison: FRAIS_LIVRAISON });
  } catch (e) { return fail(res, e); }
};

exports.menus = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    let sql = "SELECT id, restaurant_id, nom, description, categorie, prix, image, statut FROM menus WHERE restaurant_id = ? AND statut = 'actif'";
    const params = [id];
    if (CATEGORIES.includes(req.query.categorie)) { sql += ' AND categorie = ?'; params.push(req.query.categorie); }
    sql += ' ORDER BY categorie, nom';
    const [rows] = await db.query(sql, params);
    return ok(res, illustrer(rows));
  } catch (e) { return fail(res, e); }
};

exports.monRestaurant = async (req, res) => {
  try {
    const [[r]] = await db.query('SELECT * FROM restaurants WHERE proprietaire_id = ?', [req.user.id]);
    if (!r) return err(res, 'Restaurant introuvable', 404);
    return ok(res, r);
  } catch (e) { return fail(res, e); }
};

exports.modifierMonRestaurant = async (req, res) => {
  try {
    const updates = {};
    if (req.body.nom) updates.nom = v.texte(req.body.nom, 150);
    if (req.body.description !== undefined) updates.description = v.texte(req.body.description, 2000);
    if (req.body.adresse !== undefined) updates.adresse = v.texte(req.body.adresse, 255);
    if (req.body.telephone) {
      const tel = v.telephone(req.body.telephone);
      if (!v.telephoneValide(tel)) return err(res, 'Numéro de téléphone invalide', 400);
      updates.telephone = tel;
    }
    if (req.body.email !== undefined) {
      const email = v.texte(req.body.email, 150).toLowerCase() || null;
      if (email && !v.emailValide(email)) return err(res, 'Adresse email invalide', 400);
      updates.email = email;
    }
    if (req.body.latitude !== undefined && req.body.longitude !== undefined) {
      const lat = v.latitude(req.body.latitude), lng = v.longitude(req.body.longitude);
      if (lat === undefined || lng === undefined) return err(res, 'Coordonnées GPS invalides', 400);
      updates.latitude = lat; updates.longitude = lng;
    }
    if (req.file) updates.logo = cheminPublic('restaurants', req.file);
    if (!Object.keys(updates).length) return err(res, 'Aucune modification', 400);
    const set = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE restaurants SET ${set} WHERE proprietaire_id = ?`, [...Object.values(updates), req.user.id]);
    return ok(res, {}, 'Restaurant mis à jour');
  } catch (e) { return fail(res, e); }
};

// Tous les plats, y compris indisponibles (gestion côté restaurant)
exports.mesMenus = async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM menus WHERE restaurant_id = ? ORDER BY categorie, nom', [req.user.restaurant_id]);
    return ok(res, illustrer(rows));
  } catch (e) { return fail(res, e); }
};

exports.ajouterMenu = async (req, res) => {
  try {
    const nom = v.texte(req.body.nom, 150);
    const prix = v.entierPositif(req.body.prix);
    const categorie = req.body.categorie;
    if (!nom || !prix || !CATEGORIES.includes(categorie)) return err(res, 'Nom, catégorie et prix requis', 400);
    const statut = req.body.statut === 'inactif' ? 'inactif' : 'actif';
    const image = cheminPublic('plats', req.file);
    const [result] = await db.query(
      'INSERT INTO menus (restaurant_id, nom, description, categorie, prix, image, statut) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [req.user.restaurant_id, nom, v.texte(req.body.description, 1000), categorie, prix, image, statut]
    );
    return ok(res, { id: result.insertId, nom, categorie, prix, image }, 'Plat ajouté', 201);
  } catch (e) { return fail(res, e); }
};

exports.modifierMenu = async (req, res) => {
  try {
    const updates = {};
    if (req.body.nom) updates.nom = v.texte(req.body.nom, 150);
    if (req.body.description !== undefined) updates.description = v.texte(req.body.description, 1000);
    if (CATEGORIES.includes(req.body.categorie)) updates.categorie = req.body.categorie;
    if (v.entierPositif(req.body.prix)) updates.prix = v.entierPositif(req.body.prix);
    if (['actif', 'inactif'].includes(req.body.statut)) updates.statut = req.body.statut;
    if (req.file) updates.image = cheminPublic('plats', req.file);
    if (!Object.keys(updates).length) return err(res, 'Aucune modification', 400);
    const set = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    const [result] = await db.query(`UPDATE menus SET ${set} WHERE id = ? AND restaurant_id = ?`,
      [...Object.values(updates), v.entierPositif(req.params.menuId), req.user.restaurant_id]);
    if (!result.affectedRows) return err(res, 'Plat introuvable', 404);
    return ok(res, {}, 'Plat modifié');
  } catch (e) { return fail(res, e); }
};

exports.supprimerMenu = async (req, res) => {
  try {
    const [result] = await db.query('DELETE FROM menus WHERE id = ? AND restaurant_id = ?',
      [v.entierPositif(req.params.menuId), req.user.restaurant_id]);
    if (!result.affectedRows) return err(res, 'Plat introuvable', 404);
    return ok(res, {}, 'Plat supprimé');
  } catch (e) { return fail(res, e); }
};

exports.stats = async (req, res) => {
  try {
    const rid = req.user.restaurant_id;
    const [[g]] = await db.query(
      `SELECT COUNT(*) AS commandes,
              COALESCE(SUM(CASE WHEN statut <> 'annulee' THEN montant_total END), 0) AS ventes,
              COUNT(DISTINCT client_id) AS clients,
              COUNT(*) FILTER (WHERE statut IN ('en_preparation','confirmee','prete','en_route')) AS en_cours,
              COUNT(*) FILTER (WHERE created_at::date = CURRENT_DATE) AS commandes_jour,
              COALESCE(SUM(CASE WHEN DATE(created_at) = CURRENT_DATE AND statut <> 'annulee' THEN montant_total END), 0) AS ventes_jour
         FROM commandes WHERE restaurant_id = ?`, [rid]);
    const [[{ reservations }]] = await db.query('SELECT COUNT(*) AS reservations FROM reservations WHERE restaurant_id = ?', [rid]);
    const [[{ note }]] = await db.query('SELECT COALESCE(AVG(note), 0) AS note FROM avis WHERE restaurant_id = ?', [rid]);
    const [parJour] = await db.query(
      `SELECT DATE(created_at) AS jour, COUNT(*) AS commandes, COALESCE(SUM(CASE WHEN statut <> 'annulee' THEN montant_total END), 0) AS ventes
         FROM commandes WHERE restaurant_id = ? AND created_at >= (CURRENT_DATE - 13)
        GROUP BY DATE(created_at) ORDER BY jour`, [rid]);
    const [parType] = await db.query(
      'SELECT type, COUNT(*) AS nb FROM commandes WHERE restaurant_id = ? GROUP BY type', [rid]);
    const [topPlats] = await db.query(
      `SELECT ci.nom, SUM(ci.quantite) AS quantite, SUM(ci.quantite * ci.prix) AS chiffre
         FROM commande_items ci JOIN commandes c ON c.id = ci.commande_id
        WHERE c.restaurant_id = ? AND c.statut <> 'annulee'
        GROUP BY ci.nom ORDER BY quantite DESC LIMIT 5`, [rid]);
    return ok(res, {
      commandes: Number(g.commandes), ventes: Number(g.ventes), clients: Number(g.clients),
      en_cours: Number(g.en_cours || 0), commandes_jour: Number(g.commandes_jour || 0), ventes_jour: Number(g.ventes_jour),
      reservations: Number(reservations), note: Number(note).toFixed(1),
      par_jour: parJour.map(j => ({ ...j, commandes: Number(j.commandes), ventes: Number(j.ventes) })),
      par_type: parType.map(t => ({ ...t, nb: Number(t.nb) })),
      top_plats: topPlats.map(p => ({ ...p, quantite: Number(p.quantite), chiffre: Number(p.chiffre) })),
    });
  } catch (e) { return fail(res, e); }
};

// ── Équipe (serveurs et livreurs) ──────────────────────────────────────────
exports.equipe = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT u.id, u.role, u.nom, u.nom_utilisateur, u.email, u.telephone, u.avatar, u.statut, u.created_at,
              u.derniere_connexion, lp.vehicule, lp.immatriculation, lp.statut_presence, lp.total_livraisons, lp.note_moyenne,
              (SELECT COUNT(*) FROM commandes c WHERE c.serveur_id = u.id AND c.statut NOT IN ('livree','annulee')) AS commandes_en_cours
         FROM utilisateurs u
         LEFT JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
        WHERE u.restaurant_id = ? AND u.role IN ('serveur','livreur')
        ORDER BY array_position(ARRAY['en_attente','actif','suspendu']::varchar[], u.statut), u.role, u.nom`,
      [req.user.restaurant_id]
    );
    // Sans le droit « équipe » : seulement les serveurs à qui transmettre une commande, sans leurs coordonnées
    if (!peut(req.user, 'equipe'))
      return ok(res, rows.filter((m) => m.role === 'serveur' && m.statut === 'actif')
        .map(({ id, role, nom, avatar, statut, commandes_en_cours }) => ({ id, role, nom, avatar, statut, commandes_en_cours })));
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.changerStatutEquipe = async (req, res) => {
  try {
    const statut = req.body.statut;
    if (!['actif', 'suspendu'].includes(statut)) return err(res, 'Statut invalide', 400);
    const id = v.entierPositif(req.params.userId);
    const [[membre]] = id
      ? await db.query("SELECT id, nom, role, statut FROM utilisateurs WHERE id = ? AND restaurant_id = ? AND role IN ('serveur','livreur') AND nom_utilisateur NOT LIKE 'supprime-%'", [id, req.user.restaurant_id])
      : [[null]];
    if (!membre) return err(res, "Membre de l'équipe introuvable", 404);
    // Une suspension coupe immédiatement les sessions ouvertes
    await db.query(
      `UPDATE utilisateurs SET statut = ?${statut === 'suspendu' ? ', token_version = token_version + 1' : ''} WHERE id = ?`,
      [statut, id]
    );
    if (statut === 'suspendu') {
      ws.deconnecterUtilisateur(id);
      if (membre.role === 'livreur') await libererLivraisons(id);
      else await libererCommandesServeur(id);
    }
    return ok(res, {}, statut === 'actif' ? `${membre.nom} peut maintenant se connecter` : `${membre.nom} a été suspendu`);
  } catch (e) { return fail(res, e); }
};

// ── Clients ayant commandé ─────────────────────────────────────────────────
exports.clients = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT u.id, u.nom, u.telephone, u.email, u.avatar,
              COUNT(c.id) AS nb_commandes,
              COALESCE(SUM(CASE WHEN c.statut <> 'annulee' THEN c.montant_total END), 0) AS total_depense,
              MAX(c.created_at) AS derniere_commande
         FROM commandes c JOIN utilisateurs u ON u.id = c.client_id
        WHERE c.restaurant_id = ?
        GROUP BY u.id ORDER BY derniere_commande DESC LIMIT 500`,
      [req.user.restaurant_id]
    );
    return ok(res, rows.map(r => ({ ...r, nb_commandes: Number(r.nb_commandes), total_depense: Number(r.total_depense) })));
  } catch (e) { return fail(res, e); }
};

// ── Tables ─────────────────────────────────────────────────────────────────
exports.tables = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT t.*, (SELECT c.id FROM commandes c WHERE c.table_id = t.id AND c.statut NOT IN ('livree','annulee')
                     ORDER BY c.created_at DESC LIMIT 1) AS commande_en_cours
         FROM tables_restaurant t WHERE t.restaurant_id = ? ORDER BY t.numero`,
      [req.user.restaurant_id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.ajouterTable = async (req, res) => {
  try {
    const numero = v.texte(req.body.numero, 50);
    const capacite = Math.min(v.entierPositif(req.body.capacite) || 2, 100);
    if (!numero) return err(res, 'Nom de la table requis', 400);
    const [result] = await db.query('INSERT INTO tables_restaurant (restaurant_id, numero, capacite) VALUES (?, ?, ?)',
      [req.user.restaurant_id, numero, capacite]);
    return ok(res, { id: result.insertId }, 'Table ajoutée', 201);
  } catch (e) { return fail(res, e); }
};

exports.supprimerTable = async (req, res) => {
  try {
    await db.query('DELETE FROM tables_restaurant WHERE id = ? AND restaurant_id = ?', [v.entierPositif(req.params.tableId), req.user.restaurant_id]);
    return ok(res, {}, 'Table supprimée');
  } catch (e) { return fail(res, e); }
};

exports.changerStatutTable = async (req, res) => {
  try {
    const statut = req.body.statut;
    if (!['libre', 'occupee', 'reservee'].includes(statut)) return err(res, 'Statut invalide', 400);
    const [result] = await db.query('UPDATE tables_restaurant SET statut = ? WHERE id = ? AND restaurant_id = ?',
      [statut, v.entierPositif(req.params.tableId), req.user.restaurant_id]);
    if (!result.affectedRows) return err(res, 'Table introuvable', 404);
    ws.sendToRestaurant(req.user.restaurant_id, ['restaurant', 'serveur'], { type: 'TABLE_STATUT', table_id: Number(req.params.tableId), statut });
    return ok(res, {}, 'Table mise à jour');
  } catch (e) { return fail(res, e); }
};

// ── Publicités du restaurant ───────────────────────────────────────────────
exports.mesPublicites = async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM publicites WHERE restaurant_id = ? ORDER BY created_at DESC', [req.user.restaurant_id]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.creerPublicite = async (req, res) => {
  try {
    const titre = v.texte(req.body.titre, 200);
    const annonceur = v.texte(req.body.annonceur, 150);
    const type = v.texte(req.body.type, 100) || 'Promotion';
    if (!titre || !annonceur) return err(res, 'Titre et annonceur requis', 400);
    const debut = v.dateValide(req.body.date_debut) ? req.body.date_debut : null;
    const fin = v.dateValide(req.body.date_fin) ? req.body.date_fin : null;
    const [result] = await db.query(
      "INSERT INTO publicites (restaurant_id, annonceur, type, titre, image, statut, date_debut, date_fin) VALUES (?, ?, ?, ?, ?, 'en_attente', ?, ?)",
      [req.user.restaurant_id, annonceur, type, titre, cheminPublic('restaurants', req.file), debut, fin]
    );
    return ok(res, { id: result.insertId }, 'Publicité soumise à validation', 201);
  } catch (e) { return fail(res, e); }
};

exports.supprimerPublicite = async (req, res) => {
  try {
    await db.query('DELETE FROM publicites WHERE id = ? AND restaurant_id = ?', [v.entierPositif(req.params.pubId), req.user.restaurant_id]);
    return ok(res, {}, 'Publicité supprimée');
  } catch (e) { return fail(res, e); }
};
