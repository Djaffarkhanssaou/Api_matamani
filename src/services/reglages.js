// Tarifs réglés par l'administration, en FCFA. 0 = gratuit.
const db = require('../config/database');
const DEFAUTS = { publicite_jour: 0, premium_mois: 0 };

const lireTarifs = async () => {
  const [rows] = await db.query('SELECT cle, valeur FROM reglages WHERE cle IN (?)', [Object.keys(DEFAUTS)]);
  return { ...DEFAUTS, ...Object.fromEntries(rows.map((r) => [r.cle, Number(r.valeur) || 0])) };
};
const enregistrerTarif = (cle, valeur) => db.query(
  'INSERT INTO reglages (cle, valeur) VALUES (?, ?) ON CONFLICT (cle) DO UPDATE SET valeur = EXCLUDED.valeur', [cle, String(valeur)]);

module.exports = { lireTarifs, enregistrerTarif, DEFAUTS };
