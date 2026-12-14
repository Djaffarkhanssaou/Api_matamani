const db  = require('../config/database');
const ws  = require('../websocket/ws_server');
const { cheminPublic } = require('../middleware/upload');
const { ok, err, fail } = require('../utils/response');
const v = require('../utils/validation');

const TYPES   = ['brunch', 'soiree', 'match', 'buffet', 'concert', 'autre'];
const STATUTS = ['a_venir', 'en_cours', 'termine', 'annule'];

exports.liste = async (req, res) => {
  try {
    let sql = `SELECT e.*, r.nom AS restaurant_nom, r.adresse AS restaurant_adresse, r.logo AS restaurant_logo
      FROM evenements e JOIN restaurants r ON r.id = e.restaurant_id AND r.statut = 'actif'
      WHERE e.publie = 1 AND e.statut IN ('a_venir','en_cours') AND e.date_evenement >= CURRENT_DATE`;
    const params = [];
    const restaurantId = v.entierPositif(req.query.restaurant_id);
    if (restaurantId) { sql += ' AND e.restaurant_id = ?'; params.push(restaurantId); }
    if (TYPES.includes(req.query.type)) { sql += ' AND e.type = ?'; params.push(req.query.type); }
    sql += ' ORDER BY e.date_evenement ASC LIMIT 50';
    const [rows] = await db.query(sql, params);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.detail = async (req, res) => {
  try {
    const [[ev]] = await db.query(
      `SELECT e.*, r.nom AS restaurant_nom, r.adresse, r.logo FROM evenements e
         JOIN restaurants r ON r.id = e.restaurant_id WHERE e.id = ? AND e.publie = 1`,
      [v.entierPositif(req.params.id)]
    );
    if (!ev) return err(res, 'Événement introuvable', 404);
    return ok(res, ev);
  } catch (e) { return fail(res, e); }
};

exports.mesEvenements = async (req, res) => {
  try {
    const [rows] = await db.query('SELECT * FROM evenements WHERE restaurant_id = ? ORDER BY date_evenement DESC', [req.user.restaurant_id]);
    return ok(res, rows);
  } catch (e) { return fail(res, e); }
};

exports.creer = async (req, res) => {
  try {
    const { type, date_evenement, heure_debut, heure_fin } = req.body;
    const titre = v.texte(req.body.titre, 200);
    if (!TYPES.includes(type) || !titre || !v.dateValide(date_evenement) || !v.heureValide(heure_debut))
      return err(res, 'Type, titre, date et heure de début requis', 400);
    const [result] = await db.query(
      'INSERT INTO evenements (restaurant_id, type, titre, description, image, date_evenement, heure_debut, heure_fin, prix_entree, capacite_max, publie) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)',
      [req.user.restaurant_id, type, titre, v.texte(req.body.description, 2000), cheminPublic('restaurants', req.file),
        date_evenement, heure_debut, v.heureValide(heure_fin) ? heure_fin : null,
        Math.max(v.entier(req.body.prix_entree, 0), 0), v.entierPositif(req.body.capacite_max) || 50]
    );
    return ok(res, { id: result.insertId }, 'Événement créé', 201);
  } catch (e) { return fail(res, e); }
};

exports.modifier = async (req, res) => {
  try {
    const updates = {};
    if (req.body.titre) updates.titre = v.texte(req.body.titre, 200);
    if (req.body.description !== undefined) updates.description = v.texte(req.body.description, 2000);
    if (v.dateValide(req.body.date_evenement)) updates.date_evenement = req.body.date_evenement;
    if (v.heureValide(req.body.heure_debut)) updates.heure_debut = req.body.heure_debut;
    if (v.heureValide(req.body.heure_fin)) updates.heure_fin = req.body.heure_fin;
    if (req.body.prix_entree !== undefined) updates.prix_entree = Math.max(v.entier(req.body.prix_entree, 0), 0);
    if (v.entierPositif(req.body.capacite_max)) updates.capacite_max = v.entierPositif(req.body.capacite_max);
    if (STATUTS.includes(req.body.statut)) updates.statut = req.body.statut;
    if (req.file) updates.image = cheminPublic('restaurants', req.file);
    if (!Object.keys(updates).length) return err(res, 'Rien à modifier', 400);
    const set = Object.keys(updates).map(k => `${k} = ?`).join(', ');
    await db.query(`UPDATE evenements SET ${set} WHERE id = ? AND restaurant_id = ?`,
      [...Object.values(updates), v.entierPositif(req.params.id), req.user.restaurant_id]);
    return ok(res, {}, 'Événement modifié');
  } catch (e) { return fail(res, e); }
};

exports.publier = async (req, res) => {
  try {
    const publie = req.body.publie === true || req.body.publie === 1 || req.body.publie === '1';
    const id = v.entierPositif(req.params.id);
    const [result] = await db.query('UPDATE evenements SET publie = ? WHERE id = ? AND restaurant_id = ?', [publie ? 1 : 0, id, req.user.restaurant_id]);
    if (!result.affectedRows) return err(res, 'Événement introuvable', 404);
    if (publie) {
      const [[ev]] = await db.query('SELECT * FROM evenements WHERE id = ?', [id]);
      ws.sendToRole('client', { type: 'NOUVEL_EVENEMENT', evenement: ev });
    }
    return ok(res, {}, publie ? 'Événement publié' : 'Événement retiré');
  } catch (e) { return fail(res, e); }
};

exports.supprimer = async (req, res) => {
  try {
    await db.query('DELETE FROM evenements WHERE id = ? AND restaurant_id = ?', [v.entierPositif(req.params.id), req.user.restaurant_id]);
    return ok(res, {}, 'Événement supprimé');
  } catch (e) { return fail(res, e); }
};
