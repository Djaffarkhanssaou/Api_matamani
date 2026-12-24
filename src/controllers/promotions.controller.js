const crypto = require('crypto');
const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');

const TYPES   = ['pourcentage', 'montant_fixe', 'gratuit'];
const STATUTS = ['active', 'inactive', 'expiree'];

// Même calcul pour l'aperçu dans le panier et pour la commande réelle.
// articles : [{ id, nom, prix, quantite }], prix lus en base. Si la promotion vise un plat, elle ne porte que sur lui.
const verifierPromo = (promo, articles) => {
  const somme = (liste) => liste.reduce((t, a) => t + a.prix * a.quantite, 0);
  const total = somme(articles);
  if (promo.commande_min > 0 && total < promo.commande_min)
    return { erreur: `Commande minimum de ${Number(promo.commande_min).toLocaleString('fr-FR')} FCFA pour ce code` };
  const vises = promo.menu_id ? articles.filter(a => a.id === promo.menu_id) : articles;
  if (!vises.length) return { erreur: "Ce code concerne un plat qui n'est pas dans votre panier" };

  const base = somme(vises);
  const valeur = Number(promo.valeur) || 0;
  let reduction = 0;
  if (promo.type === 'pourcentage') reduction = Math.round((base * Math.min(valeur, 100)) / 100);
  if (promo.type === 'montant_fixe') reduction = Math.min(Math.round(valeur), base);
  if (promo.type === 'gratuit' && promo.menu_id) reduction = vises[0].prix;   // un plat offert
  if (reduction <= 0) return { erreur: 'Ce code ne donne aucune réduction. Contactez le restaurant.' };
  return { reduction, total };
};

const trouverPromoParCode = async (code, restaurantId) => {
  const [[promo]] = await db.query(
    `SELECT * FROM promotions
      WHERE code_promo = ? AND restaurant_id = ?
        AND statut = 'active'
        AND date_debut <= CURRENT_DATE AND date_fin >= CURRENT_DATE
        AND (limite_utilisations IS NULL OR nb_utilisations < limite_utilisations)
      LIMIT 1`,
    [String(code).toUpperCase().trim(), restaurantId]
  );
  return promo || null;
};

exports.verifierPromo = verifierPromo;
exports.trouverPromoParCode = trouverPromoParCode;

exports.liste = async (req, res) => {
  try {
    const restaurantId = v.entierPositif(req.query.restaurant_id);
    let sql = `
      SELECT p.id, p.restaurant_id, p.titre, p.description, p.type, p.valeur, p.code_promo, p.menu_id,
             p.commande_min, p.date_debut, p.date_fin, r.nom AS restaurant_nom, m.nom AS menu_nom
        FROM promotions p
        JOIN restaurants r ON r.id = p.restaurant_id AND r.statut = 'actif'
        LEFT JOIN menus m ON m.id = p.menu_id
       WHERE p.statut = 'active' AND p.date_debut <= CURRENT_DATE AND p.date_fin >= CURRENT_DATE`;
    const params = [];
    if (restaurantId) { sql += ' AND p.restaurant_id = ?'; params.push(restaurantId); }
    sql += ' ORDER BY p.created_at DESC LIMIT 100';
    const [rows] = await db.query(sql, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.appliquer = async (req, res) => {
  try {
    const restaurantId = v.entierPositif(req.body.restaurant_id);
    const code = v.texte(req.body.code_promo, 50);
    const demandes = Array.isArray(req.body.items) ? req.body.items.slice(0, 50) : [];
    if (!code || !restaurantId) return err(res, 'Code promo requis', 400);

    const promo = await trouverPromoParCode(code, restaurantId);
    if (!promo) return err(res, 'Code promo invalide ou expiré', 404);

    const articles = [];
    for (const d of demandes) {
      const menuId = v.entierPositif(d?.menu_id);
      const [[menu]] = menuId ? await db.query('SELECT id, nom, prix FROM menus WHERE id = ? AND restaurant_id = ?', [menuId, restaurantId]) : [[null]];
      if (menu) articles.push({ ...menu, quantite: Math.min(Math.max(v.entier(d.quantite, 1), 1), 99) });
    }
    if (!articles.length) return err(res, 'Votre panier est vide', 400);
    const { erreur, reduction, total: montant } = verifierPromo(promo, articles);
    if (erreur) return err(res, erreur, 400);
    return ok(res, {
      promo_id: promo.id, titre: promo.titre, type: promo.type, valeur: promo.valeur,
      code_promo: promo.code_promo, reduction, nouveau_montant: Math.max(0, montant - reduction),
    }, 'Code promo appliqué');
  } catch (e) { return fail(res, e); }
};

exports.mesPromos = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT p.*, m.nom AS menu_nom FROM promotions p LEFT JOIN menus m ON m.id = p.menu_id
        WHERE p.restaurant_id = ? ORDER BY p.created_at DESC`,
      [req.user.restaurant_id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.creer = async (req, res) => {
  try {
    const titre = v.texte(req.body.titre, 200);
    const type = req.body.type;
    const valeur = Number(req.body.valeur);
    const { date_debut, date_fin } = req.body;
    if (!titre || !TYPES.includes(type) || !v.dateValide(date_debut) || !v.dateValide(date_fin))
      return err(res, 'Titre, type et dates requis', 400);
    if (type !== 'gratuit' && (!Number.isFinite(valeur) || valeur <= 0 || (type === 'pourcentage' && valeur > 100)))
      return err(res, 'Valeur de réduction invalide', 400);
    if (date_fin < date_debut) return err(res, 'La date de fin doit suivre la date de début', 400);

    const codeSaisi = v.texte(req.body.code_promo, 50).toUpperCase().replace(/[^A-Z0-9_-]/g, '');
    // Sans code, le client ne pourrait jamais utiliser la promotion : il est généré s'il manque
    const code = codeSaisi || `MTM${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const [[codePris]] = await db.query(
      "SELECT id FROM promotions WHERE code_promo = ? AND restaurant_id = ? AND statut = 'active' AND date_fin >= CURRENT_DATE", [code, req.user.restaurant_id]);
    if (codePris) return err(res, 'Vous avez déjà une promotion active avec ce code', 409);

    let menuId = v.entierPositif(req.body.menu_id);
    if (menuId) {
      const [[menu]] = await db.query('SELECT id FROM menus WHERE id = ? AND restaurant_id = ?', [menuId, req.user.restaurant_id]);
      if (!menu) menuId = null;
    }
    if (type === 'gratuit' && !menuId) return err(res, 'Choisissez le plat offert', 400);

    const [result] = await db.query(
      `INSERT INTO promotions (restaurant_id, titre, description, type, valeur, code_promo, menu_id, commande_min,
                               date_debut, date_fin, limite_utilisations, statut)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      [req.user.restaurant_id, titre, v.texte(req.body.description, 1000), type, type === 'gratuit' ? 0 : valeur, code, menuId,
        Math.max(v.entier(req.body.commande_min, 0), 0), date_debut, date_fin, v.entierPositif(req.body.limite_utilisations)]
    );

    ws.sendToRole('client', {
      type: 'NOUVELLE_PROMOTION',
      promotion: { id: result.insertId, restaurant_id: req.user.restaurant_id, titre, type, valeur, date_fin },
    });
    return ok(res, { id: result.insertId, code_promo: code }, 'Promotion créée', 201);
  } catch (e) { return fail(res, e); }
};

exports.modifier = async (req, res) => {
  try {
    const updates = {};
    if (req.body.titre)       updates.titre = v.texte(req.body.titre, 200);
    if (req.body.description !== undefined) updates.description = v.texte(req.body.description, 1000);
    if (req.body.valeur !== undefined && Number.isFinite(Number(req.body.valeur))) updates.valeur = Number(req.body.valeur);
    if (v.dateValide(req.body.date_fin)) updates.date_fin = req.body.date_fin;
    if (STATUTS.includes(req.body.statut)) updates.statut = req.body.statut;
    if (req.body.limite_utilisations !== undefined) updates.limite_utilisations = v.entierPositif(req.body.limite_utilisations);
    if (!Object.keys(updates).length) return err(res, 'Rien à modifier', 400);

    const set = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE promotions SET ${set} WHERE id = ? AND restaurant_id = ?`,
      [...Object.values(updates), v.entierPositif(req.params.id), req.user.restaurant_id]);
    return ok(res, {}, 'Promotion mise à jour');
  } catch (e) { return fail(res, e); }
};

exports.supprimer = async (req, res) => {
  try {
    await db.query('DELETE FROM promotions WHERE id = ? AND restaurant_id = ?', [v.entierPositif(req.params.id), req.user.restaurant_id]);
    return ok(res, {}, 'Promotion supprimée');
  } catch (e) { return fail(res, e); }
};

exports.changerStatut = async (req, res) => {
  try {
    const { statut } = req.body;
    if (!STATUTS.includes(statut)) return err(res, 'Statut invalide', 400);
    await db.query('UPDATE promotions SET statut = ? WHERE id = ? AND restaurant_id = ?',
      [statut, v.entierPositif(req.params.id), req.user.restaurant_id]);
    return ok(res, {}, 'Statut mis à jour');
  } catch (e) { return fail(res, e); }
};
