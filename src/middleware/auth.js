const jwt = require('jsonwebtoken');
const db  = require('../config/database');
const { droitsDuPoste, peut } = require('../services/acces');
const { suivre } = require('../services/journal');

const JWT_OPTIONS = { algorithms: ['HS256'], issuer: 'matamani-api' };

// Vérifie le jeton, puis l'état réel du compte en base : un compte suspendu
// ou un jeton révoqué (déconnexion, changement de mot de passe) est refusé immédiatement.
const verifierJeton = async (token) => {
  const payload = jwt.verify(token, process.env.JWT_SECRET, JWT_OPTIONS);
  const [[user]] = await db.query(
    `SELECT u.id, u.role, u.nom, u.nom_utilisateur, u.statut, u.token_version, u.entreprise_id, u.mdp_provisoire, u.poste,
            ra.statut AS restaurant_statut, e.statut AS entreprise_statut, lp.verification,
            CASE WHEN u.role = 'restaurant' THEN r.id ELSE u.restaurant_id END AS restaurant_id
       FROM utilisateurs u
       LEFT JOIN restaurants r ON r.proprietaire_id = u.id
       LEFT JOIN restaurants ra ON ra.id = u.restaurant_id
       LEFT JOIN entreprises_livraison e ON e.id = u.entreprise_id
       LEFT JOIN livreurs_profil lp ON lp.utilisateur_id = u.id
      WHERE u.id = ? LIMIT 1`,
    [payload.id]
  );
  if (!user || user.statut !== 'actif' || user.token_version !== payload.tv) return null;
  // Une entreprise de livraison suspendue ferme l'accès de tous ses livreurs
  if (user.entreprise_id && user.entreprise_statut !== 'actif') return null;
  // Le personnel n'a accès qu'à un restaurant existant et actif
  if (user.role === 'personnel' && user.restaurant_statut !== 'actif') return null;
  if (user.role === 'serveur' && !(await serveurAutorise(user.id, user.restaurant_statut))) return null;
  return {
    id: user.id,
    role: user.role,
    nom: user.nom,
    nom_utilisateur: user.nom_utilisateur,
    restaurant_id: user.restaurant_id || null,
    entreprise_id: user.entreprise_id || null,
    mdp_provisoire: !!user.mdp_provisoire,
    poste: user.role === 'personnel' ? user.poste : null,
    droits: user.role === 'personnel' ? droitsDuPoste(user.poste) : [],
    // Un livreur d'entreprise partenaire ne prend des commandes qu'après vérification de ses documents
    livreur_verifie: !user.entreprise_id || user.verification === 'verifie',
  };
};

// Restaurant suspendu ou supprimé : un serveur garde l'accès seulement le temps de clôturer les tables qu'il sert
async function serveurAutorise(userId, restaurantStatut) {
  if (restaurantStatut === 'actif') return true;
  const [[{ n }]] = await db.query("SELECT COUNT(*) AS n FROM commandes WHERE serveur_id = ? AND statut IN ('confirmee','servie')", [userId]);
  return n > 0;
}

const ROUTES_MDP_PROVISOIRE = ['/api/auth/password', '/api/auth/me', '/api/auth/logout'];

// droits : droits du personnel qui ouvrent aussi la route (un seul suffit). Sans eux, une route réservée à des rôles
// est fermée au personnel.
const auth = (rolesPermis = [], ...droits) => async (req, res, next) => {
  try {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer '))
      return res.status(401).json({ success: false, message: 'Authentification requise' });
    const user = await verifierJeton(header.slice(7));
    if (!user)
      return res.status(401).json({ success: false, message: 'Session expirée, veuillez vous reconnecter' });
    if (rolesPermis.length && !rolesPermis.includes(user.role) && !(user.role === 'personnel' && peut(user, ...droits)))
      return res.status(403).json({ success: false, message: 'Accès non autorisé' });
    // Mot de passe provisoire : seul le changement de mot de passe (et la lecture du compte) reste possible
    if (user.mdp_provisoire && !ROUTES_MDP_PROVISOIRE.includes(req.originalUrl.split('?')[0].replace(/\/+$/, '')))
      return res.status(403).json({ success: false, code: 'MDP_PROVISOIRE', message: 'Vous devez d\'abord changer votre mot de passe provisoire' });
    req.user = user;
    await suivre(req, res);
    next();
  } catch (e) {
    // Base momentanément injoignable : la session reste valable, l'application ne doit pas se déconnecter
    if (!(e instanceof jwt.JsonWebTokenError)) {
      console.error(`[${new Date().toISOString()}]`, e);
      return res.status(503).json({ success: false, message: 'Le service est momentanément indisponible. Réessayez dans un instant.' });
    }
    return res.status(401).json({ success: false, message: 'Session expirée, veuillez vous reconnecter' });
  }
};

auth.verifierJeton = verifierJeton;
auth.serveurAutorise = serveurAutorise;
auth.JWT_OPTIONS = JWT_OPTIONS;
module.exports = auth;
