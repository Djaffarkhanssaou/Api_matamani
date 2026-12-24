// Adresse IP du visiteur, utilisée par les limites anti-abus.
// Sur Render, les requêtes passent par Cloudflare puis par un proxy interne : req.ip peut être l'adresse
// d'un proxy, commune à beaucoup d'utilisateurs. Cloudflare fournit la vraie adresse dans CF-Connecting-IP
// (il écrase toute valeur envoyée par le client). Ailleurs, cet en-tête est falsifiable : il est ignoré.
const SUR_RENDER = !!process.env.RENDER;

module.exports = (req) => (SUR_RENDER && req.headers['cf-connecting-ip']) || req.ip;
