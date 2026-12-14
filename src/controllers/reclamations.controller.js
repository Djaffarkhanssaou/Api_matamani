const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');

exports.creer = async (req, res) => {
  try {
    const commandeId = v.entierPositif(req.body.commande_id);
    const sujet = v.texte(req.body.sujet, 150);
    const message = v.texte(req.body.message, 2000);
    if (!commandeId || !sujet || message.length < 10) return err(res, 'Décrivez votre problème (10 caractères minimum)', 400);

    // La réclamation doit porter sur une commande du client
    const [[commande]] = await db.query('SELECT id, restaurant_id FROM commandes WHERE id = ? AND client_id = ?', [commandeId, req.user.id]);
    if (!commande) return err(res, 'Commande introuvable', 404);

    const [result] = await db.query(
      'INSERT INTO reclamations (restaurant_id, client_id, commande_id, sujet, message) VALUES (?, ?, ?, ?, ?)',
      [commande.restaurant_id, req.user.id, commandeId, sujet, message]
    );
    await ws.notifierProprietaireRestaurant(commande.restaurant_id, {
      type: 'reclamation', titre: 'Nouvelle réclamation client',
      message: `${sujet} · Commande #${commandeId}`, refId: result.insertId, refType: 'reclamation',
    });
    ws.sendToRestaurant(commande.restaurant_id, ['restaurant'], {
      type: 'NEW_RECLAMATION', reclamation: { id: result.insertId, sujet, commande_id: commandeId, statut: 'en_attente' },
    });
    return ok(res, { id: result.insertId }, 'Réclamation envoyée', 201);
  } catch (e) { return fail(res, e); }
};

exports.mesReclamations = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT r.*, rest.nom AS restaurant_nom FROM reclamations r
         JOIN restaurants rest ON rest.id = r.restaurant_id
        WHERE r.client_id = ? ORDER BY r.created_at DESC`,
      [req.user.id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.restaurantReclamations = async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT r.*, u.nom AS client_nom, u.telephone AS client_telephone, u.avatar AS client_avatar, c.montant_total
         FROM reclamations r
         JOIN utilisateurs u ON u.id = r.client_id
         JOIN commandes c ON c.id = r.commande_id
        WHERE r.restaurant_id = ? ORDER BY r.created_at DESC`,
      [req.user.restaurant_id]
    );
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.repondre = async (req, res) => {
  try {
    const reponse = v.texte(req.body.reponse, 2000);
    const statut = ['en_attente', 'en_cours', 'resolue', 'rejetee'].includes(req.body.statut) ? req.body.statut : 'resolue';
    if (!reponse) return err(res, 'Réponse requise', 400);
    const id = v.entierPositif(req.params.id);
    const [[rec]] = await db.query('SELECT * FROM reclamations WHERE id = ? AND restaurant_id = ?', [id, req.user.restaurant_id]);
    if (!rec) return err(res, 'Réclamation introuvable', 404);
    await db.query('UPDATE reclamations SET reponse = ?, statut = ? WHERE id = ?', [reponse, statut, id]);
    await ws.creerNotification({
      destinataireId: rec.client_id, restaurantId: rec.restaurant_id, type: 'reclamation',
      titre: 'Réponse à votre réclamation', message: reponse.slice(0, 300), refId: id, refType: 'reclamation',
    });
    return ok(res, {}, 'Réponse envoyée');
  } catch (e) { return fail(res, e); }
};
