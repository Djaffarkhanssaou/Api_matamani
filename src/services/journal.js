// Traçabilité : chaque action réussie de l'équipe (administration, propriétaire, personnel, serveur, livreur) est
// enregistrée avec son auteur, ce qui a été touché et les valeurs avant / après.
// Branché une seule fois dans middleware/auth.js : une nouvelle route est tracée sans rien ajouter dans son contrôleur.
const db = require('../config/database');
const { nomPoste } = require('./acces');

const fcfa = (n) => `${String(Number(n || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ')} FCFA`;
const COMMANDE = { en_preparation: 'à accepter', confirmee: 'acceptée', prete: 'prête', en_route: 'en route', servie: 'servie', livree: 'terminée', annulee: 'annulée' };
const VALEURS = {
  actif: 'actif', inactif: 'épuisé', en_attente: 'en attente', suspendu: 'suspendu', confirmee: 'confirmée', terminee: 'terminée', annulee: 'annulée',
  active: 'active', inactive: 'inactive', expiree: 'expirée', rejetee: 'refusée', en_pause: 'en pause', libre: 'libre', occupee: 'occupée', reservee: 'réservée',
  en_cours: 'en cours', resolue: 'résolue', standard: 'Standard', premium: 'Premium',
};
const ouiNon = (v) => (Number(v) ? 'oui' : 'non');
const personne = 'SELECT nom FROM utilisateurs WHERE id = ?';

// Ce qu'on sait comparer : colonne du nom, restaurant concerné, colonnes suivies { colonne: [libellé, affichage] }
const CIBLES = {
  plat:        { table: 'menus', nom: 'nom', resto: 'restaurant_id', suivi: { nom: ['Nom'], prix: ['Prix', fcfa], statut: ['Disponibilité'], categorie: ['Catégorie'], description: ['Description'], image: ['Photo', () => 'modifiée'] } },
  commande:    { table: 'commandes', resto: 'restaurant_id', suivi: { statut: ['Statut', (s) => COMMANDE[s] || s], serveur_id: ['Serveur', personne], livreur_id: ['Livreur', personne] } },
  utilisateur: { table: 'utilisateurs', nom: 'nom', resto: 'restaurant_id', suivi: { statut: ['Compte'], poste: ['Poste', nomPoste] } },
  restaurant:  { table: 'restaurants', nom: 'nom', resto: 'id', suivi: { nom: ['Nom'], adresse: ['Adresse'], telephone: ['Téléphone'], email: ['Email'], description: ['Description'], logo: ['Photo', () => 'modifiée'], statut: ['Statut'], abonnement: ['Formule'], abonnement_fin: ['Fin de formule'] } },
  table:       { table: 'tables_restaurant', nom: 'numero', resto: 'restaurant_id', suivi: { statut: ['Statut'] } },
  promotion:   { table: 'promotions', nom: 'titre', resto: 'restaurant_id', suivi: { titre: ['Titre'], statut: ['Statut'], valeur: ['Valeur'], code_promo: ['Code'], date_debut: ['Début'], date_fin: ['Fin'] } },
  evenement:   { table: 'evenements', nom: 'titre', resto: 'restaurant_id', suivi: { titre: ['Titre'], publie: ['Publié', ouiNon], prix_entree: ['Entrée', fcfa], date_evenement: ['Date'], statut: ['Statut'] } },
  reclamation: { table: 'reclamations', nom: 'sujet', resto: 'restaurant_id', suivi: { statut: ['Statut'] } },
  reservation: { table: 'reservations', resto: 'restaurant_id', suivi: { statut: ['Statut'] } },
  publicite:   { table: 'publicites', nom: 'titre', resto: 'restaurant_id', suivi: { titre: ['Titre'], statut: ['Statut'], montant: ['Montant', fcfa], date_debut: ['Début'], date_fin: ['Fin'], priorite: ['Priorité'] } },
  entreprise:  { table: 'entreprises_livraison', nom: 'nom', suivi: { statut: ['Statut'] } },
  avis:        { table: 'avis', resto: 'restaurant_id', suivi: { masque: ['Masqué', ouiNon] } },
};
const NUMEROTES = { commande: 'Commande', reservation: 'Réservation', avis: 'Avis' };

// « MÉTHODE /route » → [action, type de cible, paramètre qui porte l'identifiant]. Sans paramètre : création (data.id).
const M = '/api/restaurants/mon-restaurant';
const ACTIONS = {
  [`PUT ${M}`]: ['Modification du restaurant', 'restaurant', null],
  [`POST ${M}/menus`]: ['Ajout d\'un plat', 'plat'],
  [`PUT ${M}/menus/:menuId`]: ['Modification d\'un plat', 'plat', 'menuId'],
  [`DELETE ${M}/menus/:menuId`]: ['Suppression d\'un plat', 'plat', 'menuId'],
  'PUT /api/restaurant/menus/:id/disponibilite': ['Disponibilité d\'un plat', 'plat', 'id'],
  'PUT /api/restaurant/menus/:id/prix': ['Prix d\'un plat', 'plat', 'id'],
  [`PUT ${M}/equipe/:userId/statut`]: ['Équipe : validation ou suspension', 'utilisateur', 'userId'],
  [`POST ${M}/tables`]: ['Ajout d\'une table', 'table'],
  [`DELETE ${M}/tables/:tableId`]: ['Suppression d\'une table', 'table', 'tableId'],
  [`PUT ${M}/tables/:tableId/statut`]: ['Statut d\'une table', 'table', 'tableId'],
  [`POST ${M}/publicites`]: ['Demande de publicité', 'publicite'],
  [`DELETE ${M}/publicites/:pubId`]: ['Retrait d\'une publicité', 'publicite', 'pubId'],
  [`POST ${M}/personnel`]: ['Création d\'un compte', 'utilisateur'],
  [`PUT ${M}/personnel/:userId/poste`]: ['Changement de poste', 'utilisateur', 'userId'],
  [`PUT ${M}/personnel/:userId/statut`]: ['Compte suspendu ou réactivé', 'utilisateur', 'userId'],
  [`PUT ${M}/personnel/:userId/mot-de-passe`]: ['Nouveau mot de passe provisoire', 'utilisateur', 'userId'],
  [`DELETE ${M}/personnel/:userId`]: ['Suppression d\'un compte', 'utilisateur', 'userId'],
  'PUT /api/commandes/:id/statut': ['Statut d\'une commande', 'commande', 'id'],
  'PUT /api/commandes/:id/envoyer-serveur': ['Commande transmise à un serveur', 'commande', 'id'],
  'PUT /api/livreur/commandes/:id/accepter': ['Livraison acceptée', 'commande', 'id'],
  'PUT /api/livreur/commandes/:id/arrive': ['Livreur arrivé', 'commande', 'id'],
  'PUT /api/livreur/commandes/:id/livree': ['Commande livrée', 'commande', 'id'],
  'PUT /api/livreur/verification': ['Documents du livreur envoyés'],
  'PUT /api/reservations/:id/statut': ['Statut d\'une réservation', 'reservation', 'id'],
  'POST /api/promotions/restaurant': ['Ajout d\'une promotion', 'promotion'],
  'PUT /api/promotions/restaurant/:id/statut': ['Statut d\'une promotion', 'promotion', 'id'],
  'PUT /api/promotions/restaurant/:id': ['Modification d\'une promotion', 'promotion', 'id'],
  'DELETE /api/promotions/restaurant/:id': ['Suppression d\'une promotion', 'promotion', 'id'],
  'POST /api/evenements/restaurant': ['Ajout d\'un événement', 'evenement'],
  'PUT /api/evenements/restaurant/:id/publier': ['Publication d\'un événement', 'evenement', 'id'],
  'PUT /api/evenements/restaurant/:id': ['Modification d\'un événement', 'evenement', 'id'],
  'DELETE /api/evenements/restaurant/:id': ['Suppression d\'un événement', 'evenement', 'id'],
  'PUT /api/reclamations/restaurant/:id/repondre': ['Réponse à une réclamation', 'reclamation', 'id'],
  'PUT /api/admin/restaurants/:id/statut': ['Restaurant validé ou suspendu', 'restaurant', 'id'],
  'PUT /api/admin/restaurants/:id/abonnement': ['Formule d\'un restaurant', 'restaurant', 'id'],
  'DELETE /api/admin/restaurants/:id': ['Suppression d\'un restaurant', 'restaurant', 'id'],
  'PUT /api/admin/utilisateurs/:id/statut': ['Compte suspendu ou réactivé', 'utilisateur', 'id'],
  'PUT /api/admin/utilisateurs/:id/mot-de-passe': ['Nouveau mot de passe provisoire', 'utilisateur', 'id'],
  'PUT /api/admin/livreurs/:id/verification': ['Vérification d\'un livreur', 'utilisateur', 'id'],
  'POST /api/admin/entreprises': ['Ajout d\'une entreprise de livraison', 'entreprise'],
  'PUT /api/admin/entreprises/:id/statut': ['Statut d\'une entreprise', 'entreprise', 'id'],
  'POST /api/admin/entreprises/:id/livreurs': ['Création d\'un livreur partenaire', 'utilisateur'],
  'POST /api/admin/publicites': ['Ajout d\'une publicité', 'publicite'],
  'PUT /api/admin/publicites/:id/statut': ['Décision sur une publicité', 'publicite', 'id'],
  'POST /api/admin/publicites/:id/paiement': ['Paiement d\'une publicité', 'publicite', 'id'],
  'PUT /api/admin/reglages': ['Tarifs de la plateforme'],
  'PUT /api/admin/avis/:id': ['Modération d\'un avis', 'avis', 'id'],
  'PUT /api/auth/password': ['Changement de mot de passe'],
  'PUT /api/auth/profil': ['Modification du profil'],
  'POST /api/auth/logout': ['Déconnexion'],
};
// Trop fréquent ou sans intérêt pour le suivi
const IGNOREES = new Set(['POST /api/auth/appareil', 'PUT /api/livreur/position', 'PUT /api/livreur/statut-presence', 'PUT /api/notifications/tout-lire',
  'PUT /api/notifications/:id/lue', 'DELETE /api/notifications/:id', 'DELETE /api/auth/compte']);

const lire = async (type, id) => {
  const c = CIBLES[type];
  if (!c || !id) return null;
  const colonnes = [...new Set([...(c.nom ? [c.nom] : []), ...(c.resto ? [c.resto] : []), ...Object.keys(c.suivi)])];
  const [[ligne]] = await db.query(`SELECT ${colonnes.join(', ')} FROM ${c.table} WHERE id = ?`, [id]);
  return ligne || null;
};

const afficher = async (valeur, format) => {
  if (valeur === null || valeur === undefined || valeur === '') return 'aucun';
  if (format === personne) { const [[p]] = await db.query(personne, [valeur]); return p ? p.nom : `n° ${valeur}`; }
  const texte = String(format ? format(valeur) : (VALEURS[valeur] || valeur));
  return texte.length > 60 ? `${texte.slice(0, 57)}...` : texte;
};

const differences = async (type, avant, apres) => {
  const textes = [];
  for (const [colonne, [libelle, format]] of Object.entries(CIBLES[type].suivi)) {
    if (String(avant[colonne] ?? '') === String(apres[colonne] ?? '')) continue;
    textes.push(colonne === 'image' || colonne === 'logo' ? `${libelle} modifiée`
      : `${libelle} : ${await afficher(avant[colonne], format)} → ${await afficher(apres[colonne], format)}`);
  }
  return textes;
};

const ecrire = ({ user, action, detail, restaurantId = null, type = null, id = null }) => db.query(
  `INSERT INTO journal_actions (utilisateur_id, nom, role, poste, restaurant_id, action, detail, cible_type, cible_id)
   VALUES ((SELECT id FROM utilisateurs WHERE id = ?), ?, ?, ?, (SELECT id FROM restaurants WHERE id = ?), ?, ?, ?, ?)`,
  [user.id, String(user.nom || '').slice(0, 100), user.role, user.poste || null, restaurantId, action, String(detail).slice(0, 600), type, id]);

const incident = (e) => console.error('Journal :', e.message);

// Prépare le suivi d'une requête : lit l'état avant, puis enregistre une fois la réponse réussie envoyée
async function suivre(req, res) {
  if (req.method === 'GET' || req.user.role === 'client' || !req.route) return;
  const cle = `${req.method} ${req.baseUrl}${req.route.path === '/' ? '' : req.route.path}`;
  if (IGNOREES.has(cle)) return;
  const [action, type, parametre] = ACTIONS[cle] || [cle.slice(0, 40)];
  const user = req.user;
  let id = parametre ? parseInt(req.params[parametre], 10) || null : (parametre === null ? user.restaurant_id : null);
  const avant = await lire(type, id).catch((e) => { incident(e); return null; });

  let corps = null;
  const json = res.json.bind(res);
  res.json = (c) => { corps = c; return json(c); };
  res.on('finish', async () => {
    if (res.statusCode >= 400) return;
    try {
      if (!id && type) id = corps?.data?.id || null;
      const apres = await lire(type, id);
      const etat = apres || avant;
      const nom = type && (CIBLES[type].nom ? etat?.[CIBLES[type].nom] : id && `${NUMEROTES[type]} #${id}`);
      const suite = avant && apres ? await differences(type, avant, apres) : [];
      const message = req.trace || (suite.length ? '' : corps?.message);
      await ecrire({
        user, action, type, id,
        restaurantId: user.restaurant_id || (type && CIBLES[type].resto && etat ? (CIBLES[type].resto === 'id' ? id : etat[CIBLES[type].resto]) : null),
        detail: [nom, [message, ...suite].filter(Boolean).join(' · ')].filter(Boolean).join(' : ') || action,
      });
    } catch (e) { incident(e); }
  });
}

// Connexions, enregistrées par le contrôleur : il n'y a pas encore d'utilisateur authentifié
const connexion = (user, reussie) => {
  if (user.role === 'client') return;
  const restaurantId = user.role === 'restaurant' ? user.rest_id : user.restaurant_id;
  ecrire({ user, restaurantId, action: reussie ? 'Connexion' : 'Connexion refusée', type: 'utilisateur', id: user.id,
    detail: reussie ? 'Connexion réussie' : 'Mot de passe incorrect' }).catch(incident);
};

// filtres : restaurantId, role, poste, q, du, au (dates), cible [type, id]
async function chercher({ restaurantId, sansAdmin, role, poste, q, du, au, cible, limit = 50, offset = 0 }) {
  const ou = [], params = [];
  const ajouter = (sql, ...valeurs) => { ou.push(sql); params.push(...valeurs); };
  if (restaurantId) ajouter('j.restaurant_id = ?', restaurantId);
  if (sansAdmin) ajouter("j.role <> 'admin'");
  if (role) ajouter('j.role = ?', role);
  if (poste) ajouter('j.poste = ?', poste);
  if (q) ajouter('(j.nom ILIKE ? OR j.detail ILIKE ? OR j.action ILIKE ?)', ...Array(3).fill(`%${q.replace(/[%_\\]/g, '\\$&')}%`));
  if (du) ajouter('j.created_at >= ?::date', du);
  if (au) ajouter('j.created_at < ?::date + 1', au);
  if (cible) ajouter('j.cible_type = ? AND j.cible_id = ?', ...cible);
  const where = ou.length ? `WHERE ${ou.join(' AND ')}` : '';
  const [[{ total }]] = await db.query(`SELECT COUNT(*) AS total FROM journal_actions j ${where}`, params);
  const [lignes] = await db.query(
    `SELECT j.id, j.utilisateur_id, j.nom, j.role, j.poste, j.action, j.detail, j.cible_type, j.cible_id, j.created_at, j.restaurant_id, r.nom AS restaurant_nom
       FROM journal_actions j LEFT JOIN restaurants r ON r.id = j.restaurant_id ${where}
      ORDER BY j.created_at DESC, j.id DESC LIMIT ? OFFSET ?`, [...params, limit, offset]);
  return { total, lignes: lignes.map((l) => ({ ...l, poste_nom: nomPoste(l.poste) })) };
}

module.exports = { suivre, connexion, chercher, ACTIONS, IGNOREES };
