const router = require('express').Router();
const rateLimit = require('express-rate-limit');
const ctrl   = require('../controllers/auth.controller');
const verif  = require('../controllers/verification.controller');
const auth   = require('../middleware/auth');
const upload = require('../middleware/upload');
const ipClient = require('../middleware/ip');

// Clé = adresse IP + compte visé : le site web, qui passe par une seule IP,
// ne bloque pas tous les restaurants en même temps
const limiteConnexion = rateLimit({
  windowMs: 15 * 60 * 1000, max: parseInt(process.env.LOGIN_RATE_MAX, 10) || 20, standardHeaders: true, legacyHeaders: false,
  validate: false,
  keyGenerator: (req) => `${ipClient(req)}:${String(req.body?.nom_utilisateur || req.body?.identifiant || req.body?.email || '').toLowerCase().slice(0, 60)}`,
  message: { success: false, message: 'Trop de tentatives. Réessayez dans 15 minutes.' },
});
const limiteInscription = rateLimit({
  windowMs: 60 * 60 * 1000, max: 10, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: ipClient,
  message: { success: false, message: "Trop d'inscriptions depuis cette connexion. Réessayez plus tard." },
});

// Codes de confirmation : limite par adresse IP (en plus des limites par numéro du contrôleur)
const limiteSms = rateLimit({
  windowMs: 60 * 60 * 1000, max: parseInt(process.env.SMS_MAX_PAR_IP, 10) || 15, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: ipClient,
  message: { success: false, message: 'Trop de codes demandés depuis cette connexion. Réessayez plus tard.' },
});
const limiteVerification = rateLimit({
  windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false, validate: false, keyGenerator: ipClient,
  message: { success: false, message: 'Trop de tentatives. Réessayez dans 15 minutes.' },
});

router.get ('/code/canal',           verif.lireCanal);
router.post('/code/envoyer',         limiteSms, verif.envoyer);
router.post('/code/verifier',        limiteVerification, verif.verifier);
router.post('/sms/envoyer',              limiteSms, verif.envoyer);
router.post('/sms/verifier',             limiteVerification, verif.verifier);
router.post('/mot-de-passe/reinitialiser', limiteVerification, verif.reinitialiserMotDePasse);
router.post('/login',               limiteConnexion, ctrl.login);
router.post('/register',            limiteInscription, upload.inscription(), ctrl.register);
router.post('/register-restaurant', limiteInscription, upload.restaurantImage('logo'), ctrl.registerRestaurant);
router.get ('/restaurants',         ctrl.restaurantsInscription);
router.get ('/me',                  auth(), ctrl.me);
router.put ('/profil',              auth(), upload.avatarSeul(), ctrl.modifierProfil);
router.put ('/password',            auth(), limiteConnexion, ctrl.changePassword);
router.post('/appareil',            auth(), ctrl.enregistrerAppareil);
router.post('/logout',              auth(), ctrl.logout);
router.delete('/compte',            auth(), limiteConnexion, ctrl.supprimerCompte);

module.exports = router;
