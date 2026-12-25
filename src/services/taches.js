// Entretien quotidien : formules Premium et publicités terminées, historique de plus de 12 mois
const db = require('../config/database');

async function entretien() {
  await db.query("UPDATE restaurants SET abonnement = 'standard', abonnement_fin = NULL WHERE abonnement = 'premium' AND abonnement_fin < CURRENT_DATE");
  await db.query("UPDATE publicites SET statut = 'expiree' WHERE statut IN ('active','en_pause') AND date_fin < CURRENT_DATE");
  await db.query("DELETE FROM appareils WHERE vu_at < LOCALTIMESTAMP - INTERVAL '3 months'");
  await db.query("DELETE FROM journal_actions WHERE created_at < LOCALTIMESTAMP - INTERVAL '12 months'");
}
const lancer = () => entretien().catch((e) => console.error('Entretien :', e.message));

module.exports = { entretien, demarrer: () => { lancer(); setInterval(lancer, 6 * 3600 * 1000).unref(); } };
