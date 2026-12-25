const router = require('express').Router();
const ctrl   = require('../controllers/restaurants.controller');
const auth   = require('../middleware/auth');
const upload = require('../middleware/upload');
const personnel = require('../controllers/personnel.controller');

// R : propriétaire seulement. avec(droit) : propriétaire, ou membre du personnel dont le poste a ce droit.
const R = auth(['restaurant']);
const avec = (...droits) => auth(['restaurant'], ...droits);

// Routes spécifiques avant les routes à paramètre
router.get   ('/mon-restaurant',                     R, ctrl.monRestaurant);
router.put   ('/mon-restaurant',                     R, upload.restaurantImage('logo'), ctrl.modifierMonRestaurant);
router.get   ('/mon-restaurant/stats',               avec('ventes', 'tableau_bord'), ctrl.stats);
router.get   ('/mon-restaurant/menus',               avec('plats.voir'), ctrl.mesMenus);
router.post  ('/mon-restaurant/menus',               avec('plats.gerer'), upload.platImage('image'), ctrl.ajouterMenu);
router.put   ('/mon-restaurant/menus/:menuId',       avec('plats.gerer'), upload.platImage('image'), ctrl.modifierMenu);
router.delete('/mon-restaurant/menus/:menuId',       avec('plats.gerer'), ctrl.supprimerMenu);
router.get   ('/mon-restaurant/equipe',              avec('equipe', 'commandes.gerer'), ctrl.equipe);
router.put   ('/mon-restaurant/equipe/:userId/statut', avec('equipe'), ctrl.changerStatutEquipe);
router.get   ('/mon-restaurant/clients',             avec('clients'), ctrl.clients);
router.get   ('/mon-restaurant/tables',              auth(['restaurant', 'serveur'], 'tables'), ctrl.tables);
router.post  ('/mon-restaurant/tables',              avec('tables.gerer'), ctrl.ajouterTable);
router.delete('/mon-restaurant/tables/:tableId',     avec('tables.gerer'), ctrl.supprimerTable);
router.put   ('/mon-restaurant/tables/:tableId/statut', auth(['restaurant', 'serveur'], 'tables'), ctrl.changerStatutTable);
router.get   ('/mon-restaurant/publicites',          avec('publicites'), ctrl.mesPublicites);
router.post  ('/mon-restaurant/publicites',          avec('publicites'), upload.restaurantImage('image'), ctrl.creerPublicite);
router.delete('/mon-restaurant/publicites/:pubId',   avec('publicites'), ctrl.supprimerPublicite);

// Comptes du personnel (gérant, réceptionniste, comptable...) : propriétaire seulement
router.get   ('/mon-restaurant/postes',                        R, personnel.postes);
router.get   ('/mon-restaurant/personnel',                     R, personnel.liste);
router.post  ('/mon-restaurant/personnel',                     R, personnel.creer);
router.put   ('/mon-restaurant/personnel/:userId/poste',        R, personnel.changerPoste);
router.put   ('/mon-restaurant/personnel/:userId/statut',       R, personnel.changerStatut);
router.put   ('/mon-restaurant/personnel/:userId/mot-de-passe', R, personnel.nouveauMotDePasse);
router.delete('/mon-restaurant/personnel/:userId',              R, personnel.supprimer);

// Publiques
router.get('/',          ctrl.liste);
router.get('/photos/credits', ctrl.creditsPhotos);
router.get('/:id',       ctrl.detail);
router.get('/:id/menus', ctrl.menus);

module.exports = router;
