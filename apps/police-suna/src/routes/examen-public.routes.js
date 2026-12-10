const express = require('express');
const pool = require('../config/db');
const { logActivity } = require('../utils/activityLog');
const { notifierUser } = require('../utils/discordNotifier');
const U = require('../utils/examens');

// Pôle Instruction — côté candidat. Aucun compte : l'accès se fait avec le lien personnel (jeton aléatoire
// de 48 caractères). Les bonnes réponses ne sont jamais renvoyées par ces routes.
const router = express.Router();

const h = (tag, fn) => async (req, res) => {
  try { await fn(req, res); } catch (err) { console.error(tag, err); res.status(500).json({ error: 'Erreur serveur.' }); }
};

async function charger(token) {
  if (!/^[0-9a-f]{48}$/.test(String(token))) return null;
  const { rows } = await pool.query('SELECT * FROM examen_copies WHERE token = $1', [token]);
  return rows[0] || null;
}

// Rend la copie telle qu'elle est (réponses déjà enregistrées) et calcule les points des questions à choix.
async function enregistrerSoumission(c, reponses) {
  const notes = {};
  for (const q of c.questions) {
    const n = U.noteAuto(q, reponses[q.id]);
    if (n !== null) notes[q.id] = n;
  }
  const { rows } = await pool.query(
    `UPDATE examen_copies SET statut='soumis', soumis_le=now(), reponses=$2::jsonb, notes=$3::jsonb WHERE id=$1 AND statut='commence' RETURNING *`,
    [c.id, JSON.stringify(reponses), JSON.stringify(notes)]
  );
  if (!rows[0]) return null;
  await logActivity(null, c.candidat_nom, 'copie_soumise', `${c.titre} — ${c.candidat_nom}`);
  if (c.envoye_par) notifierUser(c.envoye_par, `📥 ${c.candidat_nom} a rendu sa copie « ${c.titre} ».`);
  return rows[0];
}

// Temps écoulé (avec 60 s de marge) : la dernière sauvegarde automatique est rendue à la place du candidat.
const limite = (c) => (c.duree_min ? new Date(c.commence_le).getTime() + c.duree_min * 60000 + 60000 : new Date(c.expire_le).getTime());
async function verifierDelais(c) {
  if (c.statut === 'commence' && Date.now() > limite(c)) return (await enregistrerSoumission(c, c.reponses)) || c;
  return c;
}
const expire = (c) => new Date(c.expire_le) < new Date();
const finLe = (c) => (c.duree_min && c.commence_le ? new Date(new Date(c.commence_le).getTime() + c.duree_min * 60000) : null);

router.get('/:token', h('[examen-public/get]', async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return res.status(404).json({ error: 'Lien invalide.' });
  c = await verifierDelais(c);
  if (['envoye', 'commence'].includes(c.statut) && expire(c)) return res.status(410).json({ error: "Ce lien a expiré. Demande un nouvel envoi à ton examinateur." });
  const out = {
    statut: c.statut, candidat_nom: c.candidat_nom, titre: c.titre, description: c.description, duree_min: c.duree_min,
    nb_questions: c.questions.length, total_points: U.totalPoints(c.questions), expire_le: c.expire_le, fin_le: finLe(c), maintenant: new Date(),
  };
  if (c.statut === 'corrige' && c.resultat_rendu) {
    const note = Number(c.note_finale); const max = Number(c.note_max);
    out.resultat = {
      note, max, pourcentage: max ? Math.round((note / max) * 100) : 0, mention: c.mention, seuil: c.seuil, commentaire: c.commentaire,
      detail: c.questions.map((q) => ({ enonce: q.enonce, points: q.points, obtenu: c.notes[q.id] ?? 0, reponse: U.texteReponse(q, c.reponses[q.id]), commentaire: c.commentaires[q.id] || '' })),
    };
  }
  res.json(out);
}));

router.post('/:token/demarrer', h('[examen-public/demarrer]', async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return res.status(404).json({ error: 'Lien invalide.' });
  c = await verifierDelais(c);
  if (c.statut === 'envoye') {
    if (expire(c)) return res.status(410).json({ error: 'Ce lien a expiré.' });
    const { rows } = await pool.query(`UPDATE examen_copies SET statut='commence', commence_le=now() WHERE id=$1 AND statut='envoye' RETURNING *`, [c.id]);
    c = rows[0] || (await charger(req.params.token));
  }
  if (c.statut !== 'commence') return res.status(409).json({ error: 'Cette copie a déjà été rendue.' });
  res.json({ questions: U.questionsPubliques(c), reponses: c.reponses, fin_le: finLe(c), maintenant: new Date() });
}));

// Sauvegarde automatique : le candidat ne perd rien s'il ferme l'onglet ou perd sa connexion.
router.post('/:token/brouillon', h('[examen-public/brouillon]', async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return res.status(404).json({ error: 'Lien invalide.' });
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return res.status(409).json({ error: 'Cette copie a déjà été rendue.' });
  await pool.query('UPDATE examen_copies SET reponses=$2::jsonb WHERE id=$1 AND statut=\'commence\'', [c.id, JSON.stringify(U.nettoyerReponses(c.questions, req.body.reponses))]);
  res.json({ ok: true });
}));

router.post('/:token/soumettre', h('[examen-public/soumettre]', async (req, res) => {
  let c = await charger(req.params.token);
  if (!c) return res.status(404).json({ error: 'Lien invalide.' });
  c = await verifierDelais(c);
  if (c.statut !== 'commence') return res.json({ ok: true, deja: true }); // déjà rendue (par le candidat ou à la fin du temps)
  const reponses = U.nettoyerReponses(c.questions, req.body.reponses);
  const manquantes = c.questions.filter((q) => q.obligatoire && reponses[q.id] === undefined).map((q) => q.id);
  if (manquantes.length) return res.status(400).json({ error: 'Réponds aux questions obligatoires avant de rendre ta copie.', manquantes });
  const rendue = await enregistrerSoumission(c, reponses);
  res.json({ ok: true, deja: !rendue });
}));

module.exports = router;
