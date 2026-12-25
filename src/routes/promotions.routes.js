const router = require('express').Router();
const ctrl   = require('../controllers/promotions.controller');
const auth   = require('../middleware/auth');

router.get ('/',          ctrl.liste);
router.get ('/publiques', ctrl.liste);
router.post('/appliquer', auth(['client']), ctrl.appliquer);

const R = auth(['restaurant'], 'promotions');
router.get   ('/restaurant',            R, ctrl.mesPromos);
router.post  ('/restaurant',            R, ctrl.creer);
router.put   ('/restaurant/:id/statut', R, ctrl.changerStatut);
router.put   ('/restaurant/:id',        R, ctrl.modifier);
router.delete('/restaurant/:id',        R, ctrl.supprimer);

module.exports = router;
