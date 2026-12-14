// Mise à niveau de la base (idempotent) : applique schema.sql, qui ne crée que ce qui manque.
// Appelé au démarrage du serveur, par npm run db:init et par npm run db:migrate.
const fs = require('fs');
const path = require('path');

async function migrate(db) {
  const sql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  await db.brut(sql);
}

module.exports = { migrate };

if (require.main === module) {
  const db = require('./database');
  migrate(db)
    .then(() => { console.log('Migration terminée.'); return db.end(); })
    .catch((e) => { console.error('Erreur de migration :', e.message); process.exit(1); });
}
