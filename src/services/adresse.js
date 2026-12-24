// Adresse lisible à partir d'une position GPS (OpenStreetMap Nominatim, gratuit).
// Règles du service : une requête par seconde au plus, application identifiée, résultats gardés en mémoire.
// https://operations.osmfoundation.org/policies/nominatim/
const URL_ADRESSE = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org/reverse';
const PAUSE = 1100;
const cache = new Map();
let file = Promise.resolve();
let enAttente = 0;

function composer(a = {}) {
  const rue = [a.house_number, a.road || a.pedestrian || a.footway || a.path].filter(Boolean).join(' ');
  const lieu = a.amenity || a.shop || a.building || '';
  const quartier = a.neighbourhood || a.quarter || a.suburb || a.city_district || a.village || '';
  const ville = a.city || a.town || a.municipality || a.county || '';
  return [...new Set([rue || lieu, quartier, ville].map(x => String(x).trim()).filter(Boolean))].join(', ').slice(0, 300) || null;
}

async function interroger(lat, lng) {
  const url = `${URL_ADRESSE}?format=jsonv2&zoom=18&addressdetails=1&accept-language=fr&lat=${lat}&lon=${lng}`;
  const r = await fetch(url, { headers: { 'User-Agent': 'MATAMANI-API/1.2 (livraison de repas, Senegal)' }, signal: AbortSignal.timeout(6000) });
  if (!r.ok) throw new Error(`Nominatim : HTTP ${r.status}`);
  return composer((await r.json()).address);
}

/** Adresse (texte) ou null si elle est introuvable ou si le service ne répond pas. */
async function depuisPosition(latitude, longitude) {
  // 4 décimales : environ 11 mètres
  const lat = Number(latitude).toFixed(4), lng = Number(longitude).toFixed(4);
  const cle = `${lat},${lng}`;
  if (cache.has(cle)) return cache.get(cle);
  if (enAttente >= 5) return null;
  enAttente++;
  const tour = file.then(() => interroger(lat, lng));
  file = tour.catch(() => {}).then(() => new Promise(r => setTimeout(r, PAUSE)));
  try {
    const adresse = await tour;
    if (cache.size >= 2000) cache.delete(cache.keys().next().value);
    cache.set(cle, adresse);
    return adresse;
  } catch (e) {
    console.error('[ADRESSE]', e.message);
    return null;
  } finally { enAttente--; }
}

module.exports = { depuisPosition };
