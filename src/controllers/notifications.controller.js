const db  = require('../config/database');
const { ok, fail } = require('../utils/response');
const v = require('../utils/validation');

exports.mes = async (req, res) => {
  try {
    const { limit, offset } = v.pagination(req.query, 30, 100);
    let sql = 'SELECT * FROM notifications WHERE destinataire_id = ?';
    const params = [req.user.id];
    if (req.query.lue === 'true' || req.query.lue === 'false') { sql += ' AND lue = ?'; params.push(req.query.lue === 'true' ? 1 : 0); }
    sql += ' ORDER BY created_at DESC LIMIT ? OFFSET ?';
    const [rows] = await db.query(sql, [...params, limit, offset]);
    // Alias en minuscules : PostgreSQL ne garde pas les majuscules (nonLues deviendrait nonlues)
    const [[{ total }]] = await db.query('SELECT COUNT(*) AS total FROM notifications WHERE destinataire_id = ? AND lue = 0', [req.user.id]);
    return ok(res, { notifications: rows, nonLues: total });
  } catch (e) { return fail(res, e); }
};

exports.marquerLue = async (req, res) => {
  try {
    await db.query('UPDATE notifications SET lue = 1 WHERE id = ? AND destinataire_id = ?', [v.entierPositif(req.params.id), req.user.id]);
    return ok(res, {}, 'Notification lue');
  } catch (e) { return fail(res, e); }
};

exports.toutLire = async (req, res) => {
  try {
    await db.query('UPDATE notifications SET lue = 1 WHERE destinataire_id = ?', [req.user.id]);
    return ok(res, {}, 'Tout lu');
  } catch (e) { return fail(res, e); }
};

exports.supprimer = async (req, res) => {
  try {
    await db.query('DELETE FROM notifications WHERE id = ? AND destinataire_id = ?', [v.entierPositif(req.params.id), req.user.id]);
    return ok(res, {}, 'Supprimée');
  } catch (e) { return fail(res, e); }
};
