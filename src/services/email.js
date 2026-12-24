// Codes de vérification par email, envoyés avec Brevo (https://developers.brevo.com/reference/sendtransacemail)
//
//   POST https://api.brevo.com/v3/smtp/email   En-tête : api-key
//
// L'envoi passe par HTTPS et non par SMTP : les offres gratuites de Render bloquent les ports SMTP.
// Sans clé BREVO_API_KEY, hors production : mode simulation, aucun email n'est envoyé et le code
// est SMS_CODE_SIMULATION (123456 par défaut), affiché dans la console du serveur.
const crypto = require('crypto');
const { ErreurSms } = require('./sms');

const URL_ENVOI = process.env.BREVO_URL || 'https://api.brevo.com/v3/smtp/email';
const CLE = process.env.BREVO_API_KEY || '';
const EXPEDITEUR = process.env.EMAIL_EXPEDITEUR || '';
const NOM = process.env.EMAIL_NOM || 'MATAMANI';
const PRODUCTION = process.env.NODE_ENV === 'production';
const SIMULATION = !PRODUCTION && (!CLE || process.env.EMAIL_SIMULATION === 'true');
const CODE_SIMULATION = process.env.SMS_CODE_SIMULATION || '123456';

const OBJETS = {
  inscription: 'confirmer votre inscription',
  reinitialisation: 'choisir un nouveau mot de passe',
};

const etat = () => (SIMULATION ? 'simulation' : CLE && EXPEDITEUR ? 'production' : 'non_configure');

const nouveauCode = () => (SIMULATION ? CODE_SIMULATION : String(crypto.randomInt(0, 1000000)).padStart(6, '0'));

// Le code n'est jamais enregistré en clair
const empreinte = (email, objet, code) =>
  crypto.createHmac('sha256', process.env.JWT_SECRET || '').update(`${email}|${objet}|${code}`).digest('hex');

const memeEmpreinte = (a, b) =>
  typeof a === 'string' && typeof b === 'string' && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Envoie le code. Lève ErreurSms (message affichable) en cas d'échec. */
async function envoyerCode(email, objet, code) {
  const but = OBJETS[objet];
  if (!but) throw new Error(`Objet de vérification inconnu : ${objet}`);
  if (SIMULATION) {
    console.log(`[EMAIL simulation] Code pour ${email} (${objet}) : ${code}`);
    return { simulation: true };
  }
  if (!CLE || !EXPEDITEUR) {
    console.error('[EMAIL] BREVO_API_KEY ou EMAIL_EXPEDITEUR manquante');
    throw new ErreurSms("L'envoi d'emails n'est pas configuré sur le serveur.", { code: 'EMAIL_NON_CONFIGURE' });
  }

  const html = `<!DOCTYPE html><html lang="fr"><body style="margin:0;padding:24px;background:#f6f4ef;font-family:Arial,sans-serif;color:#1d1d1b">
<div style="max-width:460px;margin:auto;background:#fff;border-radius:14px;padding:28px">
<h1 style="margin:0 0 14px;font-size:20px">MATAMANI</h1>
<p style="margin:0 0 18px">Voici votre code pour ${but} :</p>
<p style="margin:0 0 18px;font-size:32px;font-weight:bold;letter-spacing:8px;text-align:center">${code}</p>
<p style="margin:0;font-size:13px;color:#666">Il est valable 15 minutes. Ne le donnez à personne. Si vous n'avez rien demandé, ignorez cet email.</p>
</div></body></html>`;

  let r;
  try {
    r = await fetch(URL_ENVOI, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'api-key': CLE },
      body: JSON.stringify({
        sender: { email: EXPEDITEUR, name: NOM },
        to: [{ email }],
        subject: `${code} est votre code MATAMANI`,
        htmlContent: html,
        textContent: `Votre code MATAMANI pour ${but} : ${code}\nIl est valable 15 minutes. Ne le donnez à personne.`,
      }),
      signal: AbortSignal.timeout(15000),
    });
  } catch (e) {
    console.error('[EMAIL] Brevo injoignable :', e.message);
    throw new ErreurSms("Le service d'email est momentanément indisponible. Réessayez dans quelques minutes.", { code: 'EMAIL_INDISPONIBLE' });
  }
  if (!r.ok) {
    let d = null;
    try { d = await r.json(); } catch { d = null; }
    console.error(`[EMAIL] Brevo a refusé l'envoi (HTTP ${r.status} ${d?.code || ''}) : ${d?.message || ''}`);
    throw new ErreurSms("L'envoi de l'email a échoué. Réessayez plus tard ou contactez le support.", { code: 'EMAIL_REFUSE' });
  }
  return { simulation: false };
}

module.exports = { envoyerCode, nouveauCode, empreinte, memeEmpreinte, etat };
