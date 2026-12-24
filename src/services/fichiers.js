const fs = require('fs');
const path = require('path');
const db = require('../config/database');

// Copie des images publiques dans la base (table fichiers) : elles survivent au redémarrage du serveur
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif', '.pdf': 'application/pdf' };
const CHEMIN = /^\/(restaurants|plats|avatars)\/[\w.-]+$/;

const enregistrer = async (chemin, fichier) =>
  db.query('INSERT INTO fichiers (chemin, contenu) VALUES (?, ?)', [chemin, await fs.promises.readFile(fichier)]);

const supprimer = (chemin) => db.query('DELETE FROM fichiers WHERE chemin = ?', [chemin]);

const servir = async (req, res, next) => {
  const type = TYPES[path.extname(req.path).toLowerCase()];
  if (!['GET', 'HEAD'].includes(req.method) || !type || !CHEMIN.test(req.path)) return next();
  try {
    const [[f]] = await db.query('SELECT contenu FROM fichiers WHERE chemin = ?', ['/uploads' + req.path]);
    if (!f) return next();
    res.set({
      'Content-Type': type,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'Cache-Control': 'public, max-age=604800',
    });
    return res.send(f.contenu);
  } catch (e) { return next(e); }
};

// Au démarrage : retire les images remplacées ou jamais utilisées, pour ne pas remplir la base
const nettoyer = async (base) => {
  await base.query(
  `DELETE FROM fichiers f WHERE f.created_at < LOCALTIMESTAMP - INTERVAL '1 day'
      AND NOT EXISTS (SELECT 1 FROM restaurants WHERE logo = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM menus WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM evenements WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM publicites WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM utilisateurs WHERE avatar = f.chemin)`
  );
  await base.query(
    `DELETE FROM documents_prives d WHERE d.created_at < LOCALTIMESTAMP - INTERVAL '1 day'
        AND NOT EXISTS (SELECT 1 FROM livreurs_profil WHERE d.nom IN (document_id, photo_plaque, photo_vehicule))`
  );
};

// ── Documents des livreurs : table séparée, aucune adresse publique ──────────
const enregistrerPrive = async (nom, fichier) =>
  db.query('INSERT INTO documents_prives (nom, contenu) VALUES (?, ?)', [nom, await fs.promises.readFile(fichier)]);

const supprimerPrive = (nom) => db.query('DELETE FROM documents_prives WHERE nom = ?', [nom]);

const lirePrive = async (nom) => {
  const [[d]] = await db.query('SELECT contenu FROM documents_prives WHERE nom = ?', [nom]);
  return d ? d.contenu : null;
};

// Au démarrage : copie dans la base les fichiers utilisés qui ne sont encore que sur le disque
async function importer(base, dossierPublic, dossierPrive) {
  const [publics] = await base.query(
    `SELECT u.chemin FROM (
       SELECT logo AS chemin FROM restaurants UNION SELECT image FROM menus UNION SELECT image FROM evenements
       UNION SELECT image FROM publicites UNION SELECT avatar FROM utilisateurs) u
      WHERE u.chemin LIKE '/uploads/%' AND NOT EXISTS (SELECT 1 FROM fichiers f WHERE f.chemin = u.chemin)`);
  const [prives] = await base.query(
    `SELECT u.nom FROM (
       SELECT document_id AS nom FROM livreurs_profil UNION SELECT photo_plaque FROM livreurs_profil
       UNION SELECT photo_vehicule FROM livreurs_profil) u
      WHERE u.nom <> '' AND NOT EXISTS (SELECT 1 FROM documents_prives d WHERE d.nom = u.nom)`);
  let copies = 0, absents = 0;
  const copier = async (fichier, enregistre) => {
    if (!fs.existsSync(fichier)) { absents++; return; }
    await enregistre(fichier);
    copies++;
  };
  for (const { chemin } of publics) {
    const relatif = chemin.slice('/uploads'.length);
    if (CHEMIN.test(relatif)) await copier(path.join(dossierPublic, relatif), f => enregistrer(chemin, f));
  }
  for (const { nom } of prives) await copier(path.join(dossierPrive, path.basename(nom)), f => enregistrerPrive(nom, f));
  if (copies || absents) console.log(`Fichiers : ${copies} copié(s) du disque vers la base, ${absents} introuvable(s)`);
}

module.exports = { TYPES, enregistrer, supprimer, servir, nettoyer, enregistrerPrive, supprimerPrive, lirePrive, importer };
