// Connexion PostgreSQL.
//
// Le reste de l'API utilise la même interface qu'avec MySQL :
//   const [rows]   = await db.query('SELECT ... WHERE id = ?', [id]);
//   const [result] = await db.query('INSERT ...', [...]);   // result.insertId
//   const [result] = await db.query('UPDATE ...', [...]);   // result.affectedRows
//   const conn = await db.getConnection(); await conn.beginTransaction(); ... conn.commit() / rollback() / release()
//
// Les "?" sont convertis en $1, $2... ; un tableau devient une liste (IN (?)) et un tableau
// de tableaux devient plusieurs lignes (VALUES ?), comme avec mysql2.
const { Pool, types } = require('pg');
require('dotenv').config();

// Nombres : COUNT/SUM (bigint) et DECIMAL (numeric) renvoyés en nombres, pas en texte
types.setTypeParser(20, (v) => (v === null ? null : Number(v)));     // int8
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));   // numeric
// Dates sans heure renvoyées telles quelles ("2026-12-13")
types.setTypeParser(1082, (v) => v);
// Les horodatages sont enregistrés en UTC (sans fuseau) : relus comme UTC
types.setTypeParser(1114, (v) => (v === null ? null : new Date(v.replace(' ', 'T') + 'Z')));

const ssl = process.env.DB_SSL === 'true' ? { rejectUnauthorized: process.env.DB_SSL_STRICT !== 'false' } : undefined;

const configuration = (base = process.env.DB_NAME || 'matamani') => ({
  ...(process.env.DATABASE_URL
    ? { connectionString: process.env.DATABASE_URL }
    : {
        host: process.env.DB_HOST || 'localhost',
        port: parseInt(process.env.DB_PORT, 10) || 5432,
        database: base,
        user: process.env.DB_USER || 'postgres',
        password: process.env.DB_PASSWORD || '',
      }),
  ssl,
  max: parseInt(process.env.DB_POOL, 10) || 10,
});

// Toutes les dates du serveur en UTC. Réglé par une requête plutôt que par le paramètre
// de connexion « options », que les poolers (Neon, PgBouncer) refusent.
const FUSEAU = "SET TIME ZONE 'UTC'";

// "?" → "$n", avec développement des tableaux. Les "?" entre apostrophes ne sont pas touchés.
function convertir(sql, params = []) {
  const valeurs = [];
  let i = 0;
  let dansTexte = false;
  let sortie = '';
  for (const c of sql) {
    if (c === "'") dansTexte = !dansTexte;
    if (c !== '?' || dansTexte) { sortie += c; continue; }
    const p = params[i++];
    if (Array.isArray(p) && p.length && Array.isArray(p[0])) {
      sortie += p.map((ligne) => '(' + ligne.map((v) => { valeurs.push(v); return '$' + valeurs.length; }).join(', ') + ')').join(', ');
    } else if (Array.isArray(p)) {
      if (!p.length) { sortie += 'NULL'; continue; }   // IN (NULL) : aucune ligne, comme MySQL avec une liste vide
      sortie += p.map((v) => { valeurs.push(v); return '$' + valeurs.length; }).join(', ');
    } else {
      valeurs.push(p === undefined ? null : p);
      sortie += '$' + valeurs.length;
    }
  }
  return { texte: sortie, valeurs };
}

// Chaque INSERT renvoie l'id créé (result.insertId)
const RE_INSERT = /^\s*INSERT\s+INTO\s+(\w+)/i;
const TABLES_SANS_ID = new Set([]);

async function executer(client, sql, params) {
  let { texte, valeurs } = convertir(sql, params);
  const insert = texte.match(RE_INSERT);
  if (insert && !/\bRETURNING\b/i.test(texte) && !TABLES_SANS_ID.has(insert[1].toLowerCase())) texte += ' RETURNING id';
  const r = await client.query(texte, valeurs);
  if (r.command === 'SELECT' || (r.command !== 'INSERT' && r.command !== 'UPDATE' && r.command !== 'DELETE')) {
    return [r.rows, r.fields];
  }
  return [{ insertId: r.rows?.[0]?.id ?? null, affectedRows: r.rowCount, rows: r.rows }, r.fields];
}

function envelopper(client, liberer) {
  return {
    query: (sql, params) => executer(client, sql, params),
    // SQL brut, plusieurs instructions possibles, sans paramètres (schéma)
    brut: (sql) => client.query(sql),
    beginTransaction: () => client.query('BEGIN'),
    commit: () => client.query('COMMIT'),
    rollback: () => client.query('ROLLBACK'),
    release: () => liberer(),
    end: () => liberer(),
  };
}

// onConnect : exécuté et attendu sur chaque nouvelle connexion, avant qu'elle serve une requête
const pool = new Pool({ ...configuration(), onConnect: (client) => client.query(FUSEAU) });
pool.on('error', (e) => console.error('PostgreSQL (connexion inactive) :', e.message));

const db = {
  query: (sql, params) => executer(pool, sql, params),
  brut: (sql) => pool.query(sql),
  async getConnection() {
    const client = await pool.connect();
    return envelopper(client, () => client.release());
  },
  end: () => pool.end(),
  pool,
  configuration,
  convertir,
};

// Connexion indépendante (scripts) : même interface que db
db.connexionUnique = async (base) => {
  const { Client } = require('pg');
  const client = new Client(configuration(base));
  await client.connect();
  await client.query(FUSEAU);
  return envelopper(client, () => client.end());
};

module.exports = db;
