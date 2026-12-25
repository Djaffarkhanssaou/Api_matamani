const router = require('express').Router();
const ctrl   = require('../controllers/evenements.controller');
const auth   = require('../middleware/auth');
const upload = require('../middleware/upload');

const R = auth(['restaurant'], 'evenements');
router.get   ('/restaurant/mes-evenements', R, ctrl.mesEvenements);
router.post  ('/restaurant',                R, upload.restaurantImage('image'), ctrl.creer);
router.put   ('/restaurant/:id/publier',    R, ctrl.publier);
router.put   ('/restaurant/:id',            R, upload.restaurantImage('image'), ctrl.modifier);
router.delete('/restaurant/:id',            R, ctrl.supprimer);

router.get('/',    ctrl.liste);
router.get('/:id', ctrl.detail);

module.exports = router;
