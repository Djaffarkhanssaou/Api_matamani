const router = require('express').Router();
const ctrl   = require('../controllers/notifications.controller');
const auth   = require('../middleware/auth');

router.get   ('/',          auth(), ctrl.mes);
router.get   ('/mes',       auth(), ctrl.mes);
router.put   ('/tout-lire', auth(), ctrl.toutLire);
router.put   ('/:id/lue',   auth(), ctrl.marquerLue);
router.delete('/:id',       auth(), ctrl.supprimer);

module.exports = router;
