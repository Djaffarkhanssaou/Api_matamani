const router = require('express').Router();
const ctrl   = require('../controllers/livreur.controller');
const auth   = require('../middleware/auth');
const upload = require('../middleware/upload');

const L = auth(['livreur']);
router.get('/profil',                 L, ctrl.profil);
router.put('/verification',           L, upload.documentsLivreur(), ctrl.soumettreVerification);
router.put('/statut-presence',        L, ctrl.changerPresence);
router.get('/gains',                  L, ctrl.gains);
router.put('/position',               L, ctrl.position);
router.put('/commandes/:id/accepter', L, ctrl.accepterLivraison);
router.put('/commandes/:id/arrive',   L, ctrl.arrive);
router.put('/commandes/:id/livree',   L, ctrl.marquerLivree);

module.exports = router;
