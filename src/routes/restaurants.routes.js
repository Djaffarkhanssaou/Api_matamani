const router = require('express').Router();
const ctrl   = require('../controllers/restaurants.controller');
const auth   = require('../middleware/auth');
const upload = require('../middleware/upload');

const R = auth(['restaurant']);

// Routes spécifiques avant les routes à paramètre
router.get   ('/mon-restaurant',                     R, ctrl.monRestaurant);
router.put   ('/mon-restaurant',                     R, upload.restaurantImage('logo'), ctrl.modifierMonRestaurant);
router.get   ('/mon-restaurant/stats',               R, ctrl.stats);
router.get   ('/mon-restaurant/menus',               R, ctrl.mesMenus);
router.post  ('/mon-restaurant/menus',               R, upload.platImage('image'), ctrl.ajouterMenu);
router.put   ('/mon-restaurant/menus/:menuId',       R, upload.platImage('image'), ctrl.modifierMenu);
router.delete('/mon-restaurant/menus/:menuId',       R, ctrl.supprimerMenu);
router.get   ('/mon-restaurant/equipe',              R, ctrl.equipe);
router.put   ('/mon-restaurant/equipe/:userId/statut', R, ctrl.changerStatutEquipe);
router.get   ('/mon-restaurant/clients',             R, ctrl.clients);
router.get   ('/mon-restaurant/tables',              auth(['restaurant', 'serveur']), ctrl.tables);
router.post  ('/mon-restaurant/tables',              R, ctrl.ajouterTable);
router.delete('/mon-restaurant/tables/:tableId',     R, ctrl.supprimerTable);
router.put   ('/mon-restaurant/tables/:tableId/statut', auth(['restaurant', 'serveur']), ctrl.changerStatutTable);
router.get   ('/mon-restaurant/publicites',          R, ctrl.mesPublicites);
router.post  ('/mon-restaurant/publicites',          R, upload.restaurantImage('image'), ctrl.creerPublicite);
router.delete('/mon-restaurant/publicites/:pubId',   R, ctrl.supprimerPublicite);

// Publiques
router.get('/',          ctrl.liste);
router.get('/photos/credits', ctrl.creditsPhotos);
router.get('/:id',       ctrl.detail);
router.get('/:id/menus', ctrl.menus);

module.exports = router;
