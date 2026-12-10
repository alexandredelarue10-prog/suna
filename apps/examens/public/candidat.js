// Page publique du candidat : lien personnel (jeton), aucun compte. Les bonnes réponses ne sont jamais envoyées ici.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const T = new URLSearchParams(location.search).get('t') || '';
const BASE = 'api/public/' + encodeURIComponent(T);
const carte = $('#carte'), barre = $('#barre');
let infos = null, questions = [], ans = {}, offset = 0, finLe = null, actif = false, sale = false, timer = null, envoi = false;

async function appel(chemin, methode, corps) {
  let r;
  try { r = await fetch(BASE + chemin, { method: methode || 'GET', headers: { 'Content-Type': 'application/json' }, body: corps ? JSON.stringify(corps) : undefined }); }
  catch (_) { throw new Error('Connexion impossible. Vérifie ta connexion et réessaie.'); }
  const d = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((d && d.error) || 'Erreur ' + r.status); e.status = r.status; e.data = d; throw e; }
  return d;
}
const toast = (t) => { let e = $('#toast'); if (!e) { e = document.createElement('div'); e.id = 'toast'; e.setAttribute('role', 'status'); e.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);background:#eee8d3;color:#10200a;padding:10px 16px;border-radius:10px;z-index:99;max-width:90vw'; document.body.appendChild(e); } e.textContent = t; e.hidden = false; clearTimeout(toast.t); toast.t = setTimeout(() => { e.hidden = true; }, 4000); };
const dateLong = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
const entete = '<div class="center"><div class="emb"></div><p class="mut" style="margin:0 0 12px">Examens de Suna</p></div>';
const erreur = (m) => { carte.innerHTML = `${entete}<h2 class="center">Accès impossible</h2><p class="center">${esc(m)}</p>`; };
const repondue = (q) => { const v = ans[q.id]; return v !== undefined && v !== '' && !(Array.isArray(v) && !v.length); };

(async function () {
  if (!/^[0-9a-f]{48}$/.test(T)) return erreur('Ce lien n’est pas valide. Vérifie que tu l’as copié en entier.');
  try { infos = await appel(''); } catch (e) { return erreur(e.message); }
  offset = new Date(infos.maintenant).getTime() - Date.now();
  vue();
})();

function vue() { if (infos.resultat) return resultat(); if (infos.statut === 'soumis' || infos.statut === 'corrige') return attente(); intro(); }

function intro() {
  const reprise = infos.statut === 'commence';
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:26px">${esc(infos.titre)}</h1><p class="center">Bonjour <b>${esc(infos.candidat_nom)}</b>.</p>
    ${infos.description ? `<pre style="margin:10px 0">${esc(infos.description)}</pre>` : ''}
    <ul><li>${infos.nb_questions} question(s), ${infos.total_points} points au total.</li>
    <li>${infos.duree_min ? `Tu disposes de <b>${infos.duree_min} minutes</b> à partir du clic sur « Commencer ». Le chronomètre continue même si tu fermes la page.` : 'Pas de limite de temps.'}</li>
    <li>Tes réponses sont enregistrées automatiquement : tu peux revenir avec ce même lien jusqu’au ${dateLong(infos.expire_le)}.</li></ul>
    <button class="btn" id="go" style="width:100%">${reprise ? 'Reprendre l’examen' : 'Commencer l’examen'}</button>`;
  $('#go').addEventListener('click', demarrer);
}

async function demarrer() {
  const b = $('#go'); b.disabled = true;
  try {
    const d = await appel('/demarrer', 'POST', {});
    questions = d.questions; ans = d.reponses || {}; offset = new Date(d.maintenant).getTime() - Date.now(); finLe = d.fin_le ? new Date(d.fin_le).getTime() : null;
    examen();
  } catch (e) {
    if (e.status === 409) { try { infos = await appel(''); } catch (_) { /* ignore */ } return vue(); }
    b.disabled = false; toast(e.message);
  }
}

function examen() {
  actif = true;
  barre.innerHTML = `<div class="bar" style="max-width:780px;margin:0 auto 16px"><span id="prog"></span><span id="sauv" class="mut"></span>${finLe ? '<span class="timer" id="chrono" role="timer"></span>' : ''}</div>`;
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:24px">${esc(infos.titre)}</h1><form id="form" novalidate>
    ${questions.map((q, n) => `<fieldset class="qq" id="q-${q.id}"><legend>${n + 1}. ${esc(q.enonce)} <span class="pts">(${Number(q.points)} pt${q.points > 1 ? 's' : ''}${q.obligatoire ? ' · obligatoire' : ''})</span></legend>
      ${q.type === 'texte' ? `<input maxlength="500" data-q="${q.id}" value="${esc(ans[q.id] || '')}" aria-label="Ta réponse">`
      : q.type === 'paragraphe' ? `<textarea rows="5" maxlength="5000" data-q="${q.id}" aria-label="Ta réponse">${esc(ans[q.id] || '')}</textarea>`
      : q.options.map((o) => `<label class="choice"><input type="${q.type === 'unique' ? 'radio' : 'checkbox'}" name="r-${q.id}" value="${o.i}" data-q="${q.id}" ${q.type === 'unique' ? (ans[q.id] === o.i ? 'checked' : '') : ((ans[q.id] || []).includes(o.i) ? 'checked' : '')}> <span>${esc(o.t)}</span></label>`).join('')}</fieldset>`).join('')}
    <button type="submit" class="btn" style="width:100%">Rendre ma copie</button></form>`;
  const f = $('#form');
  f.addEventListener('input', lire); f.addEventListener('change', lire);
  f.addEventListener('submit', (e) => { e.preventDefault(); confirmer(); });
  $('#non').onclick = () => { $('#modal').hidden = true; };
  $('#oui').onclick = () => { $('#modal').hidden = true; rendre(false); };
  window.addEventListener('beforeunload', (e) => { if (actif) { e.preventDefault(); e.returnValue = ''; } });
  setInterval(() => { if (sale && actif) sauver(); }, 15000);
  if (finLe) { timer = setInterval(tick, 1000); tick(); }
  progression();
}
function lire(e) {
  const t = e.target, id = t.dataset.q; if (!id) return;
  const q = questions.find((x) => x.id === id);
  if (q.type === 'unique') ans[id] = Number(t.value);
  else if (q.type === 'multiple') ans[id] = [...document.querySelectorAll(`[name="r-${id}"]:checked`)].map((i) => Number(i.value));
  else ans[id] = t.value;
  $('#q-' + id).classList.remove('err'); sale = true; progression();
}
const progression = () => { $('#prog').textContent = `${questions.filter(repondue).length} / ${questions.length} réponses`; };
async function sauver() {
  sale = false; const s = $('#sauv');
  try { await appel('/brouillon', 'POST', { reponses: ans }); if (s) s.textContent = 'Enregistré à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
  catch (e) { sale = true; if (s) s.textContent = 'Hors ligne — nouvelle tentative…'; if (e.status === 409) { actif = false; location.reload(); } }
}
function tick() {
  const reste = finLe - (Date.now() + offset), el = $('#chrono');
  if (reste <= 0) { clearInterval(timer); el.textContent = '00:00'; rendre(true); return; }
  el.textContent = `${String(Math.floor(reste / 60000)).padStart(2, '0')}:${String(Math.floor((reste % 60000) / 1000)).padStart(2, '0')}`;
  el.classList.toggle('urgent', reste < 300000);
}
function confirmer() {
  const manque = questions.filter((q) => q.obligatoire && !repondue(q));
  if (manque.length) { manque.forEach((q) => $('#q-' + q.id).classList.add('err')); $('#q-' + manque[0].id).scrollIntoView({ behavior: 'smooth', block: 'center' }); return toast(`${manque.length} question(s) obligatoire(s) sans réponse.`); }
  const vides = questions.length - questions.filter(repondue).length;
  $('#ctxt').textContent = (vides ? `${vides} question(s) n’ont pas de réponse. ` : '') + 'Une fois la copie rendue, tu ne pourras plus la modifier.';
  $('#modal').hidden = false;
}
async function rendre(tempsEcoule) {
  if (envoi) return; envoi = true;
  try {
    await appel('/soumettre', 'POST', { reponses: ans });
    actif = false; clearInterval(timer); barre.innerHTML = '';
    carte.innerHTML = `${entete}<h2 class="center">${tempsEcoule ? 'Temps écoulé : copie rendue' : 'Copie rendue'}</h2><p class="center">Merci ${esc(infos.candidat_nom)}. Ton examinateur va corriger ta copie.</p><p class="center">Garde ce lien : tu y retrouveras ton résultat dès qu’il sera rendu.</p>`;
    window.scrollTo(0, 0);
  } catch (e) {
    envoi = false;
    if (e.status === 400 && e.data && e.data.manquantes && !tempsEcoule) e.data.manquantes.forEach((id) => $('#q-' + id) && $('#q-' + id).classList.add('err'));
    toast(e.message);
    if (tempsEcoule) setTimeout(() => { envoi = false; rendre(true); }, 4000);
  }
}
function attente() { carte.innerHTML = `${entete}<h2 class="center">Copie rendue</h2><p class="center">${esc(infos.titre)}</p><p class="center">Ta copie est en cours de correction. Reviens sur cette page avec ton lien pour voir ton résultat.</p>`; }
function resultat() {
  const r = infos.resultat, ok = r.pourcentage >= r.seuil;
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:24px">${esc(infos.titre)}</h1><p class="center">Résultat de <b>${esc(infos.candidat_nom)}</b></p>
    <div class="score">${r.note} <span style="font-size:24px">/ ${r.max}</span></div>
    <p class="center"><span class="pill" style="--c:${r.mention === 'Admis' ? '#8fbf6a' : r.mention === 'Ajourné' ? '#d4503c' : '#a3a88c'}">${esc(r.mention)}</span></p>
    <div class="track"><i style="width:${Math.min(100, r.pourcentage)}%"></i><b style="left:${r.seuil}%"></b></div>
    <p class="mut center">${r.pourcentage} % — seuil de réussite : ${r.seuil} % (${ok ? 'atteint' : 'non atteint'})</p>
    ${r.commentaire ? `<div class="card"><b>Commentaire de l’examinateur</b><pre style="margin-top:6px">${esc(r.commentaire)}</pre></div>` : ''}
    <h3 style="margin-top:22px">Détail</h3>${r.detail.map((d, i) => `<div class="card"><div class="row"><b style="flex:1">${i + 1}. ${esc(d.enonce)}</b><span>${d.obtenu} / ${d.points}</span></div>
      <p style="margin:6px 0 0"><i>${d.reponse ? esc(d.reponse) : 'Pas de réponse'}</i></p>${d.commentaire ? `<p class="mut">${esc(d.commentaire)}</p>` : ''}</div>`).join('')}`;
}
