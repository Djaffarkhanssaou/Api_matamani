const path = require('path');
const PLATS = require('../photos/plats.json');
const RESTAURANTS = require('../photos/restaurants.json');

// Photos d'illustration livrées avec l'API (licences libres, auteurs dans les fichiers .json).
// Elles ne servent que si le restaurant n'a pas mis sa propre photo.
const DOSSIERS = { plats: path.join(__dirname, '../photos/plats'), restaurants: path.join(__dirname, '../photos/restaurants') };

// « Dibi d'agneau (500 g) » et « dibi d’agneau » désignent le même plat
const cle = (nom) => String(nom || '').toLowerCase()
  .replace(/œ/g, 'oe')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/\(.*?\)/g, ' ')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim();

const PAR_NOM = new Map(PLATS.flatMap(p => p.plats.map(nom => [cle(nom), `/photos/plats/${p.fichier}`])));

const illustrer = (menus) => menus.map(m => {
  if (m.image) return m;
  const image = PAR_NOM.get(cle(m.nom));
  return image ? { ...m, image, image_illustration: true } : m;
});

// Photo de départ d'un restaurant : remplacée dès qu'il envoie la sienne
const PHOTO_PAR_DEFAUT = '/photos/restaurants/autre-restaurant.jpg';
const RESTO_PAR_NOM = new Map(RESTAURANTS.map(r => [cle(r.nom), `/photos/restaurants/${r.fichier}`]));
const photoRestaurant = (nom) => RESTO_PAR_NOM.get(cle(nom)) || PHOTO_PAR_DEFAUT;

async function completerRestaurants(db) {
  const [rows] = await db.query("SELECT id, nom FROM restaurants WHERE logo IS NULL OR logo = ''");
  for (const r of rows)
    await db.query("UPDATE restaurants SET logo = ? WHERE id = ? AND (logo IS NULL OR logo = '')", [photoRestaurant(r.nom), r.id]);
}

const credits = [
  ...PLATS.map(p => ({ ...p, sujet: p.plats[0] })),
  ...RESTAURANTS.map(r => ({ ...r, sujet: r.nom })),
].map(({ sujet, titre, auteur, licence, lien_licence, source }) => ({ sujet, titre, auteur, licence, lien_licence, source }));

module.exports = { DOSSIERS, illustrer, photoRestaurant, completerRestaurants, credits };
