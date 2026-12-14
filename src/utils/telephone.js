// Numéros de téléphone du Sénégal (indicatif +221, 9 chiffres)
//   Mobiles : 70 (Expresso), 71, 72, 75, 76 (Free), 77, 78 (Orange)
//   Fixes   : 30, 33
// Les numéros sont enregistrés sous une forme unique : "+221 77 123 45 67".

const INDICATIF = '221';
const RE_MOBILE = /^7[0-8]\d{7}$/;
const RE_FIXE   = /^3[03]\d{7}$/;

// Renvoie les 9 chiffres nationaux, ou null si le numéro n'est pas sénégalais
function chiffresNationaux(valeur) {
  if (typeof valeur !== 'string' && typeof valeur !== 'number') return null;
  let n = String(valeur).trim().replace(/[\s.\-()/]/g, '');
  if (n.startsWith('+')) n = n.slice(1);
  else if (n.startsWith('00')) n = n.slice(2);
  if (!/^\d+$/.test(n)) return null;
  if (n.length === 12 && n.startsWith(INDICATIF)) n = n.slice(3);
  return n.length === 9 ? n : null;
}

const estMobile = (valeur) => RE_MOBILE.test(chiffresNationaux(valeur) || '');
const estValide = (valeur) => {
  const n = chiffresNationaux(valeur) || '';
  return RE_MOBILE.test(n) || RE_FIXE.test(n);
};

// "+221 77 123 45 67" (forme enregistrée en base et affichée)
function normaliser(valeur) {
  const n = chiffresNationaux(valeur);
  if (!n) return null;
  return `+${INDICATIF} ${n.slice(0, 2)} ${n.slice(2, 5)} ${n.slice(5, 7)} ${n.slice(7, 9)}`;
}

// "+221771234567" (forme envoyée au fournisseur SMS)
function international(valeur) {
  const n = chiffresNationaux(valeur);
  return n ? `+${INDICATIF}${n}` : null;
}

// "+221 77 *** ** 67" (pour les messages, sans révéler tout le numéro)
function masquer(valeur) {
  const n = chiffresNationaux(valeur);
  return n ? `+${INDICATIF} ${n.slice(0, 2)} *** ** ${n.slice(7, 9)}` : '';
}

module.exports = { INDICATIF, chiffresNationaux, estMobile, estValide, normaliser, international, masquer };
