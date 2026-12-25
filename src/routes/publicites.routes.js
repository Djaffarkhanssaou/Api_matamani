const router = require('express').Router();
const ctrl   = require('../controllers/publicites.controller');
const auth   = require('../middleware/auth');

router.get ('/',         ctrl.diffusion);
router.post('/:id/vue',  auth(['client']), ctrl.vue);
router.post('/:id/clic', auth(['client']), ctrl.clic);

module.exports = router;
