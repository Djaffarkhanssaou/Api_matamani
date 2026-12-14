const ok  = (res, data = {}, message = 'Succès', code = 200) =>
  res.status(code).json({ success: true, message, data });

const err = (res, message = 'Erreur', code = 400, errors = null) =>
  res.status(code).json({ success: false, message, ...(errors && { errors }) });

// Erreur inattendue : le détail reste dans les journaux du serveur, jamais dans la réponse
const fail = (res, e) => {
  console.error(`[${new Date().toISOString()}]`, e);
  return res.status(500).json({ success: false, message: 'Une erreur interne est survenue. Réessayez plus tard.' });
};

module.exports = { ok, err, fail };
