// npm run db:init — crée la base PostgreSQL si besoin, puis les tables (peut être relancé)
require('dotenv').config();
const db = require('./database');
const { migrate } = require('./migrate');

async function init() {
  const nom = process.env.DB_NAME || 'matamani';
  if (!process.env.DATABASE_URL) {
    // Connexion à la base d'administration "postgres" pour créer la base si elle n'existe pas
    let admin;
    try {
      admin = await db.connexionUnique('postgres');
      const [existe] = await admin.query('SELECT 1 FROM pg_database WHERE datname = ?', [nom]);
      if (!existe.length) {
        if (!/^[a-z_][a-z0-9_]*$/.test(nom)) throw new Error(`Nom de base invalide : ${nom}`);
        await admin.brut(`CREATE DATABASE ${nom} ENCODING 'UTF8' TEMPLATE template0`);
        console.log(`Base ${nom} créée.`);
      }
    } catch (e) {
      // L'utilisateur n'a pas le droit de créer des bases : la base doit déjà exister
      console.warn(`Création de la base ignorée (${e.message}). Elle doit déjà exister.`);
    } finally {
      if (admin) await admin.end();
    }
  }
  console.log(`Création des tables dans ${nom}...`);
  await migrate(db);
  console.log('Base de données prête. Lancez ensuite : npm run db:seed');
  await db.end();
}

init().catch((e) => { console.error('Erreur :', e.message); process.exit(1); });
