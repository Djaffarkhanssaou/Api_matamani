const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');

// Avis d'un restaurant (public) : seul le prénom et l'initiale du client sont exposés
exports.listeRestaurant = async (req, res) => {
  try {
    const id = v.entierPositif(req.params.id);
    const { limit, offset } = v.pagination(req.query, 20, 50);
    const [rows] = await db.query(
      `SELECT a.id, a.note, a.commentaire, a.created_at, u.nom AS client_nom, u.avatar AS client_avatar
         FROM avis a JOIN utilisateurs u ON u.id = a.client_id
        WHERE a.restaurant_id = ? ORDER BY a.created_at DESC LIMIT ? OFFSET ?`,
      [id, limit, offset]
    );
    const avis = rows.map(a => {
      const [prenom, nom] = String(a.client_nom || '').split(' ');
      return { ...a, client_nom: nom ? `${prenom} ${nom[0]}.` : prenom };
    });
    const [[{ total, moyenne }]] = await db.query(
      'SELECT COUNT(*) AS total, ROUND(AVG(note), 1) AS moyenne FROM avis WHERE restaurant_id = ?', [id]);
    const [distribution] = await db.query(
      'SELECT note, COUNT(*) AS nb FROM avis WHERE restaurant_id = ? GROUP BY note ORDER BY note DESC', [id]);
    return ok(res, { avis, total, moyenne: moyenne || 0, distribution });
  } catch (e) { return fail(res, e); }
};

exports.soumettre = async (req, res) => {
  try {
    const restaurantId = v.entierPositif(req.params.id);
    const note = v.entier(req.body.note);
    const commandeId = v.entierPositif(req.body.commande_id);
    if (!note || note < 1 || note > 5) return err(res, 'La note doit être entre 1 et 5', 400);
    if (!commandeId) return err(res, 'Une commande est requise pour laisser un avis', 400);

    const [[commande]] = await db.query(
      `SELECT id FROM commandes WHERE id = ? AND client_id = ? AND restaurant_id = ? AND statut IN ('livree','servie')`,
      [commandeId, req.user.id, restaurantId]
    );
    if (!commande) return err(res, 'Commande introuvable ou non terminée', 404);

    const [[existing]] = await db.query('SELECT id FROM avis WHERE commande_id = ?', [commandeId]);
    if (existing) return err(res, 'Vous avez déjà laissé un avis pour cette commande', 409);

    const [result] = await db.query(
      'INSERT INTO avis (restaurant_id, client_id, commande_id, note, commentaire) VALUES (?, ?, ?, ?, ?)',
      [restaurantId, req.user.id, commandeId, note, v.texte(req.body.commentaire, 1000)]
    );
    const [[{ moyenne }]] = await db.query('SELECT ROUND(AVG(note), 2) AS moyenne FROM avis WHERE restaurant_id = ?', [restaurantId]);
    await db.query('UPDATE restaurants SET note_moyenne = ? WHERE id = ?', [moyenne, restaurantId]);
    return ok(res, { id: result.insertId, note, moyenne }, 'Avis soumis', 201);
  } catch (e) { return fail(res, e); }
};

exports.mesAvis = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT a.*, r.nom AS restaurant_nom, r.logo AS restaurant_logo
         FROM avis a JOIN restaurants r ON r.id = a.restaurant_id
        WHERE a.client_id = ? ORDER BY a.created_at DESC`,
      [req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.commandesSansAvis = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT c.id, c.restaurant_id, c.montant_total, c.created_at, r.nom AS restaurant_nom
         FROM commandes c JOIN restaurants r ON r.id = c.restaurant_id
         LEFT JOIN avis a ON a.commande_id = c.id
        WHERE c.client_id = ? AND c.statut IN ('livree','servie') AND a.id IS NULL
        ORDER BY c.created_at DESC`,
      [req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.changerDisponibilite = async (req, res) => {
  try {
    const { statut, raison } = req.body;
    if (!['actif', 'inactif'].includes(statut)) return err(res, 'Statut doit être "actif" ou "inactif"', 400);
    const id = v.entierPositif(req.params.id);
    const [result] = await db.query(
      'UPDATE menus SET statut = ?, raison_indisponible = ? WHERE id = ? AND restaurant_id = ?',
      [statut, statut === 'inactif' ? (v.texte(raison, 100) || 'Temporairement indisponible') : null, id, req.user.restaurant_id]
    );
    if (!result.affectedRows) return err(res, 'Plat introuvable', 404);
    ws.sendToRole('client', { type: 'MENU_DISPONIBILITE', restaurant_id: req.user.restaurant_id, menu_id: id, statut, raison: v.texte(raison, 100) || null });
    return ok(res, {}, statut === 'inactif' ? 'Plat marqué comme indisponible' : 'Plat remis en disponibilité');
  } catch (e) { return fail(res, e); }
};

exports.modifierPrix = async (req, res) => {
  try {
    const prix = v.entierPositif(req.body.prix);
    if (!prix) return err(res, 'Prix invalide', 400);
    const [result] = await db.query('UPDATE menus SET prix = ? WHERE id = ? AND restaurant_id = ?',
      [prix, v.entierPositif(req.params.id), req.user.restaurant_id]);
    if (!result.affectedRows) return err(res, 'Plat introuvable', 404);
    return ok(res, { prix }, 'Prix mis à jour');
  } catch (e) { return fail(res, e); }
};
