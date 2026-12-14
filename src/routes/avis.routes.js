const router = require('express').Router();
const ctrl   = require('../controllers/avis.controller');
const auth   = require('../middleware/auth');

router.get ('/restaurants/:id/avis', ctrl.listeRestaurant);
router.post('/restaurants/:id/avis', auth(['client']), ctrl.soumettre);
router.get ('/mes-avis',             auth(['client']), ctrl.mesAvis);
router.get ('/commandes-sans-avis',  auth(['client']), ctrl.commandesSansAvis);

// Disponibilité et prix des plats
router.put('/restaurant/menus/:id/disponibilite', auth(['restaurant']), ctrl.changerDisponibilite);
router.put('/restaurant/menus/:id/prix',          auth(['restaurant']), ctrl.modifierPrix);

module.exports = router;
