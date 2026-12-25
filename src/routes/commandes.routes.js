const router = require('express').Router();
const ctrl   = require('../controllers/commandes.controller');
const recus  = require('../controllers/recus.controller');
const auth   = require('../middleware/auth');
const rateLimit = require('express-rate-limit');

const limiteAdresse = rateLimit({ windowMs: 10 * 60 * 1000, max: 20, standardHeaders: true, legacyHeaders: false, validate: false,
  keyGenerator: (req) => `compte:${req.user.id}`, message: { success: false, message: 'Trop de demandes. Saisissez votre adresse.' } });

router.post('/',                    auth(['client']),                                 ctrl.creer);
router.post('/adresse',             auth(['client']), limiteAdresse,                  ctrl.adresseDepuisPosition);
router.get ('/mes-commandes',       auth(['client']),                                 ctrl.mesCommandes);
router.get ('/restaurant',          auth(['restaurant'], 'commandes.voir'),           ctrl.commandesRestaurant);
router.get ('/livreur',             auth(['livreur']),                                ctrl.commandesLivreur);
router.get ('/serveur',             auth(['serveur']),                                ctrl.commandesServeur);
router.get ('/:id',                 auth(),                                           ctrl.detail);
router.get ('/:id/recu',            auth(),                                           recus.commande);
router.put ('/:id/statut',          auth(['restaurant', 'serveur', 'admin'], 'commandes.gerer', 'commandes.prete'), ctrl.changerStatut);
router.put ('/:id/annuler',         auth(['client']),                                 ctrl.annulerParClient);
router.put ('/:id/envoyer-serveur', auth(['restaurant'], 'commandes.gerer'),          ctrl.envoyerAuServeur);

module.exports = router;
