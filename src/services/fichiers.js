const fs = require('fs');
const path = require('path');
const db = require('../config/database');

// Copie des images publiques dans la base (table fichiers) : elles survivent au redémarrage du serveur
const TYPES = { '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp', '.gif': 'image/gif' };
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
const nettoyer = (base) => base.query(
  `DELETE FROM fichiers f WHERE f.created_at < LOCALTIMESTAMP - INTERVAL '1 day'
      AND NOT EXISTS (SELECT 1 FROM restaurants WHERE logo = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM menus WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM evenements WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM publicites WHERE image = f.chemin)
      AND NOT EXISTS (SELECT 1 FROM utilisateurs WHERE avatar = f.chemin)`
);

module.exports = { enregistrer, supprimer, servir, nettoyer };
