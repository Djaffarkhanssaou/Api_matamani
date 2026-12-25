const router = require('express').Router();
const ctrl   = require('../controllers/reclamations.controller');
const auth   = require('../middleware/auth');

router.post('/',                        auth(['client']),     ctrl.creer);
router.get ('/mes-reclamations',        auth(['client']),     ctrl.mesReclamations);
router.get ('/restaurant',              auth(['restaurant'], 'reclamations'), ctrl.restaurantReclamations);
router.put ('/restaurant/:id/repondre', auth(['restaurant'], 'reclamations'), ctrl.repondre);

module.exports = router;
