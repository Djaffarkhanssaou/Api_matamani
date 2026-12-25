const { ok, fail } = require('../utils/response');
const v = require('../utils/validation');
const { chercher } = require('../services/journal');
const { POSTES } = require('../services/acces');

const ROLES = ['admin', 'restaurant', 'personnel', 'serveur', 'livreur'];
const filtres = (q) => {
  const { limit, page, offset } = v.pagination(q, 50, 200);
  return {
    page, limit, offset, q: v.texte(q.q, 80) || null,
    role: ROLES.includes(q.role) ? q.role : null, poste: Object.hasOwn(POSTES, String(q.poste)) ? q.poste : null,
    du: v.dateValide(q.du) ? q.du : null, au: v.dateValide(q.au) ? q.au : null,
  };
};
const repondre = async (res, f) => {
  try { return ok(res, { ...(await chercher(f)), page: f.page, limit: f.limit }); } catch (e) { return fail(res, e); }
};

exports.admin = (req, res) => repondre(res, { ...filtres(req.query), restaurantId: v.entierPositif(req.query.restaurant_id) });
// Le propriétaire voit son équipe, pas le travail de l'administration
exports.restaurant = (req, res) => (req.user.restaurant_id
  ? repondre(res, { ...filtres(req.query), restaurantId: req.user.restaurant_id, sansAdmin: true })
  : ok(res, { total: 0, lignes: [], page: 1, limit: 50 }));
