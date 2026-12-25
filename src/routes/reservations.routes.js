const router = require('express').Router();
const ctrl   = require('../controllers/reservations.controller');
const auth   = require('../middleware/auth');

router.post  ('/',                 auth(['client']),                        ctrl.creer);
router.get   ('/mes-reservations', auth(['client']),                        ctrl.mesReservations);
router.get   ('/restaurant',       auth(['restaurant', 'serveur'], 'reservations'),         ctrl.reservationsRestaurant);
router.put   ('/:id/statut',       auth(['restaurant', 'serveur', 'admin'], 'reservations'), ctrl.changerStatut);
router.delete('/:id',              auth(['client']),                        ctrl.annuler);

module.exports = router;
