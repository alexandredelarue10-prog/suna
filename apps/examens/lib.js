// Outils partagés du pôle Instruction (examens) : validation, correction automatique, mélange.
const crypto = require('crypto');

const TYPES = ['texte', 'paragraphe', 'unique', 'multiple'];
const CHOIX = ['unique', 'multiple'];
const MENTIONS = ['Admis', 'Ajourné', 'Sans mention'];

const texte = (v, max) => String(v ?? '').trim().slice(0, max);
const nouveauId = () => 'q' + crypto.randomBytes(4).toString('hex');
const genToken = () => crypto.randomBytes(24).toString('hex'); // 48 caractères hexadécimaux : lien personnel d'une copie
const tirer = (alphabet, n) => Array.from(crypto.randomBytes(n), (b) => alphabet[b % alphabet.length]).join('');
const genSlug = () => tirer('abcdefghjkmnpqrstuvwxyz23456789', 10); // lien public d'un examen
const genCode = () => tirer('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 6); // code personnel du candidat (sans caractères ambigus)
// Cellule CSV sûre pour Excel : neutralise les formules (=, +, -, @) et échappe les guillemets.
const csv = (v) => { let t = String(v ?? '').replace(/\r?\n/g, ' '); if (/^[=+\-@\t]/.test(t)) t = "'" + t; return /[";]/.test(t) ? '"' + t.replace(/"/g, '""') + '"' : t; };
const somme = (a) => a.reduce((x, y) => x + (Number(y) || 0), 0);
const totalPoints = (qs) => somme(qs.map((q) => q.points));
const dateFr = (d) => new Date(d).toLocaleString('fr-FR', { timeZone: 'Europe/Paris', dateStyle: 'long', timeStyle: 'short' });

// Valide et normalise la liste de questions envoyée par l'éditeur.
function nettoyerQuestions(brut) {
  if (!Array.isArray(brut) || brut.length === 0) return { error: 'Ajoute au moins une question.' };
  if (brut.length > 100) return { error: '100 questions maximum.' };
  const vus = new Set();
  const out = [];
  for (const [i, q] of brut.entries()) {
    const n = `Question ${i + 1}`;
    if (!q || typeof q !== 'object') return { error: `${n} : invalide.` };
    if (!TYPES.includes(q.type)) return { error: `${n} : type inconnu.` };
    const enonce = texte(q.enonce, 1000);
    if (!enonce) return { error: `${n} : l'énoncé est vide.` };
    const pts = Number(q.points);
    if (!Number.isFinite(pts) || pts < 0 || pts > 100) return { error: `${n} : les points doivent être entre 0 et 100.` };
    let id = typeof q.id === 'string' && /^q[0-9a-f]{8}$/.test(q.id) ? q.id : nouveauId();
    while (vus.has(id)) id = nouveauId();
    vus.add(id);
    const item = { id, type: q.type, enonce, points: Math.round(pts * 2) / 2, obligatoire: !!q.obligatoire, explication: texte(q.explication, 500), options: [], bonnes: [] };
    if (CHOIX.includes(q.type)) {
      const options = Array.isArray(q.options) ? q.options.map((o) => texte(o, 300)) : [];
      if (options.length < 2 || options.length > 12 || options.some((o) => !o)) return { error: `${n} : 2 à 12 options, aucune vide.` };
      const bonnes = [...new Set((Array.isArray(q.bonnes) ? q.bonnes : []).map(Number))]
        .filter((x) => Number.isInteger(x) && x >= 0 && x < options.length).sort((a, b) => a - b);
      if (item.points > 0 && bonnes.length === 0) return { error: `${n} : coche la ou les bonnes réponses.` };
      if (q.type === 'unique' && bonnes.length > 1) return { error: `${n} : une seule bonne réponse en choix unique.` };
      item.options = options;
      item.bonnes = bonnes;
    }
    out.push(item);
  }
  return { questions: out };
}

// Points automatiques d'une question à choix (null = correction manuelle).
function noteAuto(q, rep) {
  if (!CHOIX.includes(q.type) || q.bonnes.length === 0) return null;
  const r = q.type === 'unique' ? (Number.isInteger(rep) ? [rep] : []) : (Array.isArray(rep) ? rep : []);
  return r.length === q.bonnes.length && q.bonnes.every((b) => r.includes(b)) ? q.points : 0;
}

// Ne garde des réponses envoyées par le candidat que celles qui correspondent aux questions.
function nettoyerReponses(qs, brut) {
  const out = {};
  if (!brut || typeof brut !== 'object') return out;
  for (const q of qs) {
    const v = brut[q.id];
    if (v === undefined || v === null) continue;
    if (q.type === 'texte' || q.type === 'paragraphe') {
      const t = String(v).slice(0, q.type === 'texte' ? 500 : 5000);
      if (t.trim()) out[q.id] = t;
    } else if (q.type === 'unique') {
      const x = Number(v);
      if (Number.isInteger(x) && x >= 0 && x < q.options.length) out[q.id] = x;
    } else if (Array.isArray(v)) {
      const a = [...new Set(v.map(Number))].filter((x) => Number.isInteger(x) && x >= 0 && x < q.options.length).sort((x, y) => x - y);
      if (a.length) out[q.id] = a;
    }
  }
  return out;
}

// Réponse du candidat en texte lisible (correction, PDF, résultat).
function texteReponse(q, rep) {
  if (rep === undefined || rep === null || rep === '') return '';
  if (q.type === 'unique') return q.options[rep] ?? '';
  if (q.type === 'multiple') return (Array.isArray(rep) ? rep : []).map((i) => q.options[i]).filter(Boolean).join(', ');
  return String(rep);
}

// Mélange reproductible (même candidat = même ordre à chaque chargement de page).
function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function melanger(arr, rand) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

// Questions telles que le candidat les voit : jamais de bonnes réponses. Les options gardent
// leur indice d'origine (i) pour que la correction reste exacte même si l'ordre est mélangé.
function questionsPubliques(copie) {
  const rand = rng(copie.id * 2654435761);
  const qs = copie.melanger ? melanger(copie.questions, rand) : copie.questions;
  return qs.map((q) => {
    let options = q.options.map((t, i) => ({ i, t }));
    if (copie.melanger && CHOIX.includes(q.type)) options = melanger(options, rand);
    return { id: q.id, type: q.type, enonce: q.enonce, points: q.points, obligatoire: q.obligatoire, options };
  });
}

module.exports = { genSlug, genCode, csv, TYPES, CHOIX, MENTIONS, texte, genToken, somme, totalPoints, dateFr, nettoyerQuestions, noteAuto, nettoyerReponses, texteReponse, questionsPubliques };
