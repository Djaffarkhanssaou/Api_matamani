const router = require('express').Router();
const ctrl   = require('../controllers/commandes.controller');
const auth   = require('../middleware/auth');

router.post('/',                    auth(['client']),                                 ctrl.creer);
router.get ('/mes-commandes',       auth(['client']),                                 ctrl.mesCommandes);
router.get ('/restaurant',          auth(['restaurant']),                             ctrl.commandesRestaurant);
router.get ('/livreur',             auth(['livreur']),                                ctrl.commandesLivreur);
router.get ('/serveur',             auth(['serveur']),                                ctrl.commandesServeur);
router.get ('/:id',                 auth(),                                           ctrl.detail);
router.put ('/:id/statut',          auth(['restaurant', 'serveur', 'admin']),            ctrl.changerStatut);
router.put ('/:id/annuler',         auth(['client']),                                 ctrl.annulerParClient);
router.put ('/:id/envoyer-serveur', auth(['restaurant']),                             ctrl.envoyerAuServeur);

module.exports = router;
