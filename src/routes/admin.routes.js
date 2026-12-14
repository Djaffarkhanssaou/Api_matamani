const router = require('express').Router();
const ctrl   = require('../controllers/admin.controller');
const auth   = require('../middleware/auth');

const A = auth(['admin']);
router.get   ('/stats',                    A, ctrl.stats);
router.get   ('/restaurants',              A, ctrl.restaurants);
router.put   ('/restaurants/:id/statut',   A, ctrl.changerStatutRestaurant);
router.delete('/restaurants/:id',          A, ctrl.supprimerRestaurant);
router.get   ('/utilisateurs',             A, ctrl.utilisateurs);
router.put   ('/utilisateurs/:id/statut',  A, ctrl.changerStatutUtilisateur);
router.get   ('/commandes',                A, ctrl.commandes);
router.get   ('/livreurs',                 A, ctrl.livreurs);
router.get   ('/livreurs/:id/verification', A, ctrl.verificationLivreur);
router.get   ('/livreurs/:id/documents/:type', A, ctrl.documentLivreur);
router.put   ('/livreurs/:id/verification', A, ctrl.decisionVerification);
router.get   ('/entreprises',              A, ctrl.entreprises);
router.post  ('/entreprises',              A, ctrl.creerEntreprise);
router.put   ('/entreprises/:id/statut',   A, ctrl.changerStatutEntreprise);
router.post  ('/entreprises/:id/livreurs', A, ctrl.creerLivreurEntreprise);
router.get   ('/publicites',               A, ctrl.publicites);
router.put   ('/publicites/:id/statut',    A, ctrl.changerStatutPub);

module.exports = router;
