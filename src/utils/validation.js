// Règles de validation partagées par les contrôleurs
const tel = require('./telephone');

const RE_NOM_UTILISATEUR = /^[a-z0-9._-]{3,30}$/;
const RE_EMAIL = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

const texte = (v, max = 255) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

const entier = (v, defaut = null) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : defaut;
};

const entierPositif = (v) => {
  const n = entier(v);
  return n !== null && n > 0 ? n : null;
};

const nomUtilisateur = (v) => texte(v, 30).toLowerCase();

const nomUtilisateurValide = (v) => RE_NOM_UTILISATEUR.test(v);

const emailValide = (v) => RE_EMAIL.test(v) && v.length <= 150;

// Numéro sénégalais mis sous la forme "+221 77 123 45 67" (inchangé s'il n'est pas reconnu)
const telephone = (v) => tel.normaliser(v) || texte(v, 25);

// Fixe ou mobile (restaurants, entreprises)
const telephoneValide = (v) => tel.estValide(v);

// Mobile uniquement : les comptes reçoivent leurs codes par SMS
const mobileValide = (v) => tel.estMobile(v);

const MESSAGE_TEL = 'Numéro invalide : saisissez un numéro sénégalais (ex. 77 123 45 67)';
const MESSAGE_MOBILE = 'Numéro invalide : saisissez un numéro mobile sénégalais (ex. 77 123 45 67)';

// Au moins 8 caractères, une lettre et un chiffre
const motDePasseValide = (v) =>
  typeof v === 'string' && v.length >= 8 && v.length <= 128 && /[A-Za-z]/.test(v) && /[0-9]/.test(v);

const MESSAGE_MDP = 'Le mot de passe doit contenir au moins 8 caractères, dont une lettre et un chiffre';

const coordonnee = (v, min, max) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? n : undefined;
};

const latitude  = (v) => coordonnee(v, -90, 90);
const longitude = (v) => coordonnee(v, -180, 180);

const pagination = (query, defautLimite = 20, maxLimite = 100) => {
  const limit = Math.min(Math.max(entier(query.limit, defautLimite), 1), maxLimite);
  const page  = Math.max(entier(query.page, 1), 1);
  return { limit, page, offset: (page - 1) * limit };
};

const dateValide = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));
const heureValide = (v) => typeof v === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v);

module.exports = {
  texte, entier, entierPositif, nomUtilisateur, nomUtilisateurValide, emailValide,
  telephone, telephoneValide, mobileValide, MESSAGE_TEL, MESSAGE_MOBILE, motDePasseValide, MESSAGE_MDP, latitude, longitude,
  pagination, dateValide, heureValide,
};
