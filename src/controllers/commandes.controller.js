const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');
const { calculerReduction, trouverPromoParCode } = require('./promotions.controller');

const TYPES     = ['livraison', 'a_emporter', 'sur_place'];
const STATUTS   = ['en_preparation', 'confirmee', 'en_route', 'servie', 'livree', 'annulee'];
const PAIEMENTS = ['especes', 'mobile_money', 'carte'];
const FINAUX    = ['livree', 'annulee'];
// Frais de livraison en FCFA (Dakar : 1 000 FCFA par défaut, réglable dans .env)
const FRAIS_LIVRAISON = parseInt(process.env.FRAIS_LIVRAISON, 10) || 1000;

const LIBELLES_STATUT = {
  en_preparation: 'en préparation', confirmee: 'confirmée', en_route: 'en route',
  servie: 'servie', livree: 'livrée', annulee: 'annulée',
};
const LIBELLES_TYPE = { livraison: 'Livraison', a_emporter: 'À emporter', sur_place: 'Sur place' };

const formatFcfa = (n) => `${Number(n || 0).toLocaleString('fr-FR')} FCFA`;

// Commande avec tout ce dont ont besoin le restaurant, le serveur, le livreur et le client
async function chargerCommande(id) {
  const [[commande]] = await db.query(
    `SELECT c.*,
            r.nom AS restaurant_nom, r.adresse AS restaurant_adresse, r.telephone AS restaurant_telephone,
            r.logo AS restaurant_logo, r.latitude AS restaurant_latitude, r.longitude AS restaurant_longitude,
            u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar,
            t.numero AS table_numero,
            s.nom AS serveur_nom, s.telephone AS serveur_telephone,
            l.nom AS livreur_nom, l.telephone AS livreur_telephone, l.avatar AS livreur_avatar,
            el.nom AS livreur_entreprise
       FROM commandes c
       JOIN restaurants r ON r.id = c.restaurant_id
       JOIN utilisateurs u ON u.id = c.client_id
       LEFT JOIN tables_restaurant t ON t.id = c.table_id
       LEFT JOIN utilisateurs s ON s.id = c.serveur_id
       LEFT JOIN utilisateurs l ON l.id = c.livreur_id
       LEFT JOIN entreprises_livraison el ON el.id = l.entreprise_id
      WHERE c.id = ?`,
    [id]
  );
  if (!commande) return null;
  const [items] = await db.query('SELECT id, menu_id, nom, prix, quantite FROM commande_items WHERE commande_id = ? ORDER BY id', [id]);
  return { ...commande, items };
}

// Un restaurant a ses propres livreurs dès qu'un livreur actif lui est rattaché.
// Sinon, ses livraisons reviennent aux livreurs des entreprises partenaires.
const SANS_LIVREUR_PROPRE = `NOT EXISTS (
  SELECT 1 FROM utilisateurs lo
   WHERE lo.role = 'livreur' AND lo.statut = 'actif' AND lo.restaurant_id = c.restaurant_id)`;

async function restaurantSansLivreur(restaurantId) {
  const [[ligne]] = await db.query(
    "SELECT COUNT(*) AS n FROM utilisateurs WHERE role = 'livreur' AND statut = 'actif' AND restaurant_id = ?",
    [restaurantId]
  );
  return Number(ligne.n) === 0;
}

// Qui peut consulter une commande (partenaireDispo : le restaurant n'a pas de livreur propre)
function peutVoir(u, c, partenaireDispo = false) {
  if (u.role === 'admin') return true;
  if (u.role === 'client') return u.id === c.client_id;
  if (u.role === 'livreur' && u.entreprise_id) {
    return c.type === 'livraison' && (c.livreur_id === u.id || (c.livreur_id === null && partenaireDispo));
  }
  if (u.restaurant_id != c.restaurant_id) return false;
  if (u.role === 'restaurant') return true;
  if (u.role === 'serveur') return c.type === 'sur_place' || c.serveur_id === u.id;
  if (u.role === 'livreur') return c.type === 'livraison' && (c.livreur_id === null || c.livreur_id === u.id);
  return false;
}

async function notifierChangement(commande, statut) {
  await ws.creerNotification({
    destinataireId: commande.client_id, restaurantId: commande.restaurant_id, type: 'statut_commande',
    titre: 'Mise à jour de votre commande',
    message: `Commande #${commande.id} : ${LIBELLES_STATUT[statut] || statut}`,
    refId: commande.id, refType: 'commande',
  });
  const evenement = { type: 'COMMANDE_STATUT_UPDATE', commande_id: commande.id, statut };
  ws.sendToUser(commande.client_id, evenement);
  ws.sendToRestaurant(commande.restaurant_id, ['restaurant'], evenement);
  if (commande.serveur_id) ws.sendToUser(commande.serveur_id, evenement);
  if (commande.livreur_id) ws.sendToUser(commande.livreur_id, evenement);
}

exports.FRAIS_LIVRAISON = FRAIS_LIVRAISON;
exports.chargerCommande = chargerCommande;
exports.restaurantSansLivreur = restaurantSansLivreur;
exports.SANS_LIVREUR_PROPRE = SANS_LIVREUR_PROPRE;
exports.notifierChangement = notifierChangement;

exports.creer = async (req, res) => {
  try {
    const restaurantId = v.entierPositif(req.body.restaurant_id);
    const type = req.body.type;
    const items = Array.isArray(req.body.items) ? req.body.items : [];
    if (!restaurantId || !TYPES.includes(type)) return err(res, 'Restaurant ou type de commande invalide', 400);
    if (!items.length || items.length > 50) return err(res, 'Votre panier est vide', 400);

    const [[restaurant]] = await db.query("SELECT id, nom FROM restaurants WHERE id = ? AND statut = 'actif'", [restaurantId]);
    if (!restaurant) return err(res, 'Restaurant introuvable', 404);

    const modePaiement = PAIEMENTS.includes(req.body.mode_paiement) ? req.body.mode_paiement : 'especes';
    const noteClient = v.texte(req.body.note_client, 500) || null;

    let tableId = null;
    if (type === 'sur_place' && req.body.table_id) {
      tableId = v.entierPositif(req.body.table_id);
      const [[table]] = await db.query('SELECT id FROM tables_restaurant WHERE id = ? AND restaurant_id = ?', [tableId, restaurantId]);
      if (!table) return err(res, 'Table introuvable dans ce restaurant', 400);
    }

    let adresse = null, lat = null, lng = null;
    if (type === 'livraison') {
      adresse = v.texte(req.body.adresse, 500);
      lat = v.latitude(req.body.latitude);
      lng = v.longitude(req.body.longitude);
      if (lat === undefined || lng === undefined) return err(res, 'Position GPS invalide', 400);
      if ((lat === null) !== (lng === null)) return err(res, 'Position GPS incomplète', 400);
      if (!adresse && lat === null) return err(res, 'Adresse de livraison requise', 400);
      if (!adresse) adresse = 'Position GPS partagée';
    }

    // Les prix viennent toujours de la base, jamais du téléphone
    let sousTotal = 0;
    const itemsVerifies = [];
    for (const item of items) {
      const menuId = v.entierPositif(item?.menu_id);
      const [[menu]] = menuId
        ? await db.query("SELECT id, nom, prix FROM menus WHERE id = ? AND restaurant_id = ? AND statut = 'actif'", [menuId, restaurantId])
        : [[null]];
      if (!menu) return err(res, "Un plat de votre panier n'est plus disponible", 400);
      const qte = Math.min(Math.max(v.entier(item.quantite, 1), 1), 99);
      sousTotal += menu.prix * qte;
      itemsVerifies.push({ ...menu, quantite: qte });
    }

    let reduction = 0, promoId = null;
    const code = v.texte(req.body.code_promo, 50);
    if (code) {
      const promo = await trouverPromoParCode(code, restaurantId);
      if (!promo) return err(res, 'Code promo invalide ou expiré', 400);
      if (promo.commande_min > 0 && sousTotal < promo.commande_min)
        return err(res, `Commande minimum de ${formatFcfa(promo.commande_min)} pour ce code`, 400);
      reduction = calculerReduction(promo, sousTotal);
      promoId = promo.id;
    }

    const frais = type === 'livraison' ? FRAIS_LIVRAISON : 0;
    const montantTotal = Math.max(0, sousTotal - reduction) + frais;

    const conn = await db.getConnection();
    let cmdId;
    try {
      await conn.beginTransaction();
      const [result] = await conn.query(
        `INSERT INTO commandes (restaurant_id, client_id, type, table_id, adresse, latitude, longitude, montant_total,
                                frais_livraison, reduction, promo_id, mode_paiement, note_client, statut)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'en_preparation')`,
        [restaurantId, req.user.id, type, tableId, adresse, lat, lng, montantTotal, frais, reduction, promoId, modePaiement, noteClient]
      );
      cmdId = result.insertId;
      await conn.query(
        'INSERT INTO commande_items (commande_id, menu_id, nom, prix, quantite) VALUES ?',
        [itemsVerifies.map(i => [cmdId, i.id, i.nom, i.prix, i.quantite])]
      );
      if (promoId) await conn.query('UPDATE promotions SET nb_utilisations = nb_utilisations + 1 WHERE id = ?', [promoId]);
      await conn.commit();
    } catch (e) {
      await conn.rollback();
      throw e;
    } finally {
      conn.release();
    }

    const commande = await chargerCommande(cmdId);
    const lieu = type === 'sur_place' ? (commande.table_numero || 'Table non précisée') : LIBELLES_TYPE[type];

    // Le restaurant est toujours prévenu : c'est lui qui transmet les commandes sur place au serveur
    await ws.notifierProprietaireRestaurant(restaurantId, {
      type: type === 'sur_place' ? 'commande_sur_place' : type === 'livraison' ? 'commande_livraison' : 'commande_emporter',
      titre: `Nouvelle commande · ${LIBELLES_TYPE[type]}`,
      message: `${lieu} · ${commande.client_nom} · ${formatFcfa(montantTotal)}`,
      refId: cmdId, refType: 'commande',
    });
    if (type === 'livraison') {
      await ws.notifierLivreursRestaurant(restaurantId, {
        type: 'commande_livraison', titre: 'Nouvelle livraison disponible',
        message: `${restaurant.nom} · ${adresse} · ${formatFcfa(montantTotal)}`,
        refId: cmdId, refType: 'commande',
      });
      ws.sendToRestaurant(restaurantId, ['livreur'], { type: 'NEW_LIVRAISON', commande });
      // Restaurant sans livreur propre : les livreurs des entreprises partenaires sont prévenus
      if (await restaurantSansLivreur(restaurantId)) {
        await ws.notifierLivreursPartenaires({
          type: 'commande_livraison', titre: 'Nouvelle livraison disponible',
          message: `${restaurant.nom} · ${adresse} · ${formatFcfa(montantTotal)}`,
          refId: cmdId, refType: 'commande',
        });
        await ws.sendToPartenaires({ type: 'NEW_LIVRAISON', commande });
      }
    }
    ws.sendToRestaurant(restaurantId, ['restaurant'], { type: 'NEW_COMMANDE', commande });

    return ok(res, { commande }, 'Commande envoyée au restaurant', 201);
  } catch (e) { return fail(res, e); }
};

exports.mesCommandes = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.id, c.restaurant_id, c.type, c.statut, c.montant_total, c.frais_livraison, c.reduction, c.adresse,
              c.latitude, c.longitude, c.livreur_latitude, c.livreur_longitude, c.created_at, c.updated_at,
              r.nom AS restaurant, r.nom AS restaurant_nom, r.logo AS restaurant_logo, r.telephone AS restaurant_telephone,
              l.nom AS livreur_nom, l.telephone AS livreur_telephone, l.avatar AS livreur_avatar,
              el.nom AS livreur_entreprise,
              t.numero AS table_numero,
              (SELECT COALESCE(SUM(quantite), 0) FROM commande_items ci WHERE ci.commande_id = c.id) AS nb_articles,
              (SELECT COUNT(*) FROM avis a WHERE a.commande_id = c.id) AS avis_donne
         FROM commandes c
         JOIN restaurants r ON r.id = c.restaurant_id
         LEFT JOIN utilisateurs l ON l.id = c.livreur_id
         LEFT JOIN entreprises_livraison el ON el.id = l.entreprise_id
         LEFT JOIN tables_restaurant t ON t.id = c.table_id
        WHERE c.client_id = ?
        ORDER BY c.created_at DESC
        LIMIT 100`,
      [req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.detail = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    if (!id) return err(res, 'Commande introuvable', 404);
    const commande = await chargerCommande(id);
    if (!commande) return err(res, 'Commande introuvable', 404);
    const partenaireDispo = req.user.entreprise_id && req.user.livreur_verifie && commande.livreur_id === null
      ? await restaurantSansLivreur(commande.restaurant_id) : false;
    if (!peutVoir(req.user, commande, partenaireDispo)) return err(res, 'Commande introuvable', 404);
    // Rétrocompatibilité : l'ancien format renvoyait { commande, items }
    return ok(res, { commande, items: commande.items });
  } catch (e) { return fail(res, e); }
};

exports.changerStatut = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!STATUTS.includes(statut)) return err(res, 'Statut invalide', 400);
    const id = v.entierPositif(req.params.id);
    const [[commande]] = id ? await db.query('SELECT * FROM commandes WHERE id = ?', [id]) : [[null]];
    if (!commande) return err(res, 'Commande introuvable', 404);

    const u = req.user;
    if (u.role !== 'admin') {
      const livreurPartenaire = u.role === 'livreur' && u.entreprise_id && commande.livreur_id === u.id;
      if (!livreurPartenaire && u.restaurant_id != commande.restaurant_id) return err(res, 'Commande introuvable', 404);
      if (FINAUX.includes(commande.statut)) return err(res, 'Cette commande est déjà clôturée', 409);
      if (u.role === 'serveur') {
        if (commande.type !== 'sur_place' || (commande.serveur_id && commande.serveur_id !== u.id))
          return err(res, "Cette commande n'est pas assignée à votre service", 403);
        if (!['confirmee', 'servie', 'livree'].includes(statut)) return err(res, 'Action non autorisée', 403);
      }
      if (u.role === 'livreur') {
        if (commande.type !== 'livraison' || commande.livreur_id !== u.id || statut !== 'en_route')
          return err(res, 'Action non autorisée', 403);
      }
    }

    await db.query('UPDATE commandes SET statut = ? WHERE id = ?', [statut, commande.id]);
    await notifierChangement(commande, statut);
    return ok(res, { commande_id: commande.id, statut }, 'Statut mis à jour');
  } catch (e) { return fail(res, e); }
};

// Le restaurant transmet une commande sur place à un serveur de son équipe
exports.envoyerAuServeur = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const serveurId = v.entierPositif(req.body.serveur_id);
    if (!id || !serveurId) return err(res, 'Choisissez un serveur', 400);

    const [[commande]] = await db.query('SELECT * FROM commandes WHERE id = ? AND restaurant_id = ?', [id, req.user.restaurant_id]);
    if (!commande) return err(res, 'Commande introuvable', 404);
    if (commande.type !== 'sur_place') return err(res, 'Seules les commandes sur place sont transmises au serveur', 400);
    if (FINAUX.includes(commande.statut)) return err(res, 'Cette commande est déjà clôturée', 409);

    const [[serveur]] = await db.query(
      "SELECT id, nom FROM utilisateurs WHERE id = ? AND role = 'serveur' AND restaurant_id = ? AND statut = 'actif'",
      [serveurId, req.user.restaurant_id]
    );
    if (!serveur) return err(res, 'Serveur introuvable ou inactif', 404);

    const nouveauStatut = commande.statut === 'en_preparation' ? 'confirmee' : commande.statut;
    await db.query(
      'UPDATE commandes SET serveur_id = ?, envoyee_serveur_at = LOCALTIMESTAMP, statut = ? WHERE id = ?',
      [serveur.id, nouveauStatut, commande.id]
    );

    const complete = await chargerCommande(commande.id);
    const articles = complete.items.map(i => `${i.quantite}× ${i.nom}`).join(', ');
    await ws.creerNotification({
      destinataireId: serveur.id, restaurantId: commande.restaurant_id, type: 'commande_sur_place',
      titre: `Commande #${commande.id} à servir · ${complete.table_numero || 'Sur place'}`,
      message: `${complete.client_nom} · ${articles}`.slice(0, 500),
      refId: commande.id, refType: 'commande',
    });
    ws.sendToUser(serveur.id, { type: 'COMMANDE_ASSIGNEE', commande: complete });
    if (nouveauStatut !== commande.statut) await notifierChangement({ ...commande, serveur_id: serveur.id }, nouveauStatut);

    return ok(res, { commande: complete }, `Commande transmise à ${serveur.nom}`);
  } catch (e) { return fail(res, e); }
};

exports.commandesRestaurant = async (req, res) => {
  try {
    const { statut, type } = req.query;
    const { limit, offset } = v.pagination(req.query, 50, 200);
    let where = 'WHERE c.restaurant_id = ?';
    const params = [req.user.restaurant_id];
    if (STATUTS.includes(statut)) { where += ' AND c.statut = ?'; params.push(statut); }
    if (TYPES.includes(type))     { where += ' AND c.type = ?';   params.push(type); }

    const [rows] = await db.query(
      `SELECT c.id, c.type, c.statut, c.montant_total, c.frais_livraison, c.reduction, c.adresse, c.created_at,
              c.mode_paiement, c.note_client, c.serveur_id, c.livreur_id,
              u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar,
              t.numero AS table_numero, s.nom AS serveur_nom, l.nom AS livreur_nom, el.nom AS livreur_entreprise,
              (SELECT COALESCE(SUM(quantite), 0) FROM commande_items ci WHERE ci.commande_id = c.id) AS nb_articles
         FROM commandes c
         JOIN utilisateurs u ON u.id = c.client_id
         LEFT JOIN tables_restaurant t ON t.id = c.table_id
         LEFT JOIN utilisateurs s ON s.id = c.serveur_id
         LEFT JOIN utilisateurs l ON l.id = c.livreur_id
         LEFT JOIN entreprises_livraison el ON el.id = l.entreprise_id
        ${where}
        ORDER BY c.created_at DESC
        LIMIT ? OFFSET ?`,
      [...params, limit, offset]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

// vue = disponibles | en_cours | historique (par défaut : disponibles + en cours)
// Livreur d'un restaurant : uniquement les livraisons de ce restaurant.
// Livreur d'une entreprise partenaire : les livraisons des restaurants sans livreur propre,
// puis les siennes quel que soit le restaurant.
exports.commandesLivreur = async (req, res) => {
  try {
    const partenaire = !!req.user.entreprise_id;
    if (!partenaire && !req.user.restaurant_id) return ok(res, []);
    if (partenaire && !req.user.livreur_verifie) return ok(res, []);
    const vue = req.query.vue;
    const params = [];
    const portee = partenaire ? SANS_LIVREUR_PROPRE : 'c.restaurant_id = ?';
    const dispo = `(c.livreur_id IS NULL AND c.statut IN ('en_preparation','confirmee') AND ${portee})`;
    const dispoParams = partenaire ? [] : [req.user.restaurant_id];
    let filtre;
    if (vue === 'disponibles') {
      filtre = dispo; params.push(...dispoParams);
    } else if (vue === 'en_cours') {
      filtre = "c.livreur_id = ? AND c.statut = 'en_route'"; params.push(req.user.id);
    } else if (vue === 'historique') {
      filtre = "c.livreur_id = ? AND c.statut IN ('livree','annulee')"; params.push(req.user.id);
    } else {
      filtre = `(${dispo} OR (c.livreur_id = ? AND c.statut = 'en_route'))`;
      params.push(...dispoParams, req.user.id);
    }
    // Un livreur de restaurant reste limité à son restaurant ; un partenaire est limité par le filtre lui-même
    const restriction = partenaire ? '' : 'c.restaurant_id = ? AND ';
    const [rows] = await db.query(
      `SELECT c.id, c.type, c.statut, c.montant_total, c.frais_livraison, c.adresse, c.latitude, c.longitude,
              c.mode_paiement, c.note_client, c.livreur_id, c.created_at, c.updated_at,
              u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar,
              r.nom AS restaurant_nom, r.adresse AS restaurant_adresse, r.telephone AS restaurant_telephone,
              r.latitude AS restaurant_latitude, r.longitude AS restaurant_longitude,
              (SELECT COALESCE(SUM(quantite), 0) FROM commande_items ci WHERE ci.commande_id = c.id) AS nb_articles
         FROM commandes c
         JOIN utilisateurs u ON u.id = c.client_id
         JOIN restaurants r ON r.id = c.restaurant_id
        WHERE ${restriction}c.type = 'livraison' AND ${filtre}
        ORDER BY c.created_at DESC
        LIMIT 100`,
      partenaire ? params : [req.user.restaurant_id, ...params]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

// Le serveur voit les commandes que le restaurant lui a transmises
exports.commandesServeur = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.id, c.type, c.statut, c.montant_total, c.created_at, c.envoyee_serveur_at, c.note_client, c.serveur_id,
              u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar,
              t.numero AS table_numero,
              (SELECT COALESCE(SUM(quantite), 0) FROM commande_items ci WHERE ci.commande_id = c.id) AS nb_articles
         FROM commandes c
         JOIN utilisateurs u ON u.id = c.client_id
         LEFT JOIN tables_restaurant t ON t.id = c.table_id
        WHERE c.restaurant_id = ? AND c.type = 'sur_place' AND c.serveur_id = ?
        ORDER BY array_position(ARRAY['confirmee','en_preparation','servie','livree','annulee']::varchar[], c.statut), c.created_at DESC
        LIMIT 100`,
      [req.user.restaurant_id, req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};
