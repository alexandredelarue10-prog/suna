// Page publique : lien d'examen (?e=…) pour tout le monde, puis lien personnel de la copie (?t=…).
// Aucun compte. Les bonnes réponses ne sont jamais envoyées ici (sauf, après correction, si l'examinateur l'a choisi).
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const P = new URLSearchParams(location.search), E = P.get('e') || '';
let T = P.get('t') || '';
const carte = $('#carte'), barre = $('#barre');
let exam = null, infos = null, questions = [], ans = {}, offset = 0, finLe = null, actif = false, sale = false, timer = null, envoi = false, sorties = 0;

async function appel(url, methode, corps) {
  let r;
  try { r = await fetch(url, { method: methode || 'GET', headers: { 'Content-Type': 'application/json' }, body: corps ? JSON.stringify(corps) : undefined }); }
  catch (_) { throw new Error('Connexion impossible. Vérifie ta connexion et réessaie.'); }
  const d = await r.json().catch(() => null);
  if (!r.ok) { const e = new Error((d && d.error) || 'Erreur ' + r.status); e.status = r.status; e.data = d; throw e; }
  return d;
}
const perso = (chemin, m, b) => appel('api/public/' + encodeURIComponent(T) + chemin, m, b);
const pub = (chemin, m, b) => appel('api/p/' + encodeURIComponent(E) + chemin, m, b);
const stock = { get() { try { return JSON.parse(localStorage.getItem('exa:' + E)); } catch (_) { return null; } }, set(v) { try { localStorage.setItem('exa:' + E, JSON.stringify(v)); } catch (_) { /* navigation privée */ } }, del() { try { localStorage.removeItem('exa:' + E); } catch (_) { /* ignore */ } } };
let toastT = null;
function toast(t) { let e = $('#toast'); if (!e) { e = document.createElement('div'); e.id = 'toast'; e.setAttribute('role', 'status'); document.body.appendChild(e); } e.textContent = t; e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, 4200); }
const dateLong = (d) => new Date(d).toLocaleString('fr-FR', { dateStyle: 'long', timeStyle: 'short' });
const entete = '<div class="center"><div class="emb"></div><p class="mut" style="margin:0 0 12px">Examens de Suna</p></div>';
const erreur = (m) => { carte.innerHTML = `${entete}<h2 class="center">Accès impossible</h2><p class="center">${esc(m)}</p>`; };
const repondue = (q) => { const v = ans[q.id]; return v !== undefined && v !== '' && !(Array.isArray(v) && !v.length); };
const urlCopie = () => location.origin + location.pathname + '?t=' + T;
const memoriser = (code) => { if (E) stock.set({ token: T, code }); history.replaceState(null, '', 'candidat.html?t=' + T); };

(async function init() {
  if (E) {
    try { exam = await pub(''); } catch (e) { return erreur(e.message); }
    const s = stock.get();
    if (s && s.token) {
      T = s.token;
      try { infos = await perso(''); offset = new Date(infos.maintenant).getTime() - Date.now(); history.replaceState(null, '', 'candidat.html?t=' + T); return vue(); }
      catch (e) { T = ''; stock.del(); }
    }
    return accueilPublic();
  }
  if (!/^[0-9a-f]{48}$/.test(T)) return erreur('Ce lien n’est pas valide. Vérifie que tu l’as copié en entier.');
  try { infos = await perso(''); } catch (e) { return erreur(e.message); }
  offset = new Date(infos.maintenant).getTime() - Date.now();
  vue();
})();

/* ----- Lien public : accueil, début, reprise ----- */
function accueilPublic(msgErreur, ouvrirCode) {
  const f = (exam.nb_questions + ' question(s), ' + exam.total_points + ' points au total');
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:26px">${esc(exam.titre)}</h1>
    ${exam.description ? `<pre style="margin:10px 0">${esc(exam.description)}</pre>` : ''}
    <ul><li>${f}.</li><li>${exam.duree_min ? `Tu disposes de <b>${exam.duree_min} minutes</b> à partir du clic sur « Commencer ». Le chronomètre continue même si tu fermes la page.` : 'Pas de limite de temps.'}</li>
    ${exam.date_limite ? `<li>À rendre avant le ${dateLong(exam.date_limite)}.</li>` : ''}<li>Tes réponses sont enregistrées automatiquement. Quitter l’onglet pendant l’examen est noté.</li>
    ${exam.resultat_auto ? '<li>Tu verras ton résultat dès que tu auras rendu ta copie.</li>' : '<li>Tu recevras un code personnel pour retrouver ta copie et ton résultat une fois corrigé.</li>'}</ul>
    ${(exam.cours || []).length ? `<div class="card"><b>Cours à réviser</b><ul style="margin:8px 0 0">${exam.cours.map((c) => `<li><a href="cours.html?c=${c.id}" target="_blank" rel="noopener" style="color:var(--or)">${esc(c.titre)}</a></li>`).join('')}</ul></div>` : ''}
    ${exam.ouvert ? `<form id="fd"><label for="nom">Ton nom</label><input id="nom" maxlength="80" autocomplete="name" required>
      ${exam.info_label ? `<label for="info">${esc(exam.info_label)}</label><input id="info" maxlength="80">` : ''}<div class="err" id="er" role="alert">${esc(msgErreur || '')}</div><button class="btn" style="width:100%" type="submit">Commencer l’examen</button></form>`
    : `<div class="card center"><b>${exam.ferme_par_date ? 'La date limite est dépassée.' : 'Cet examen n’est pas ouvert pour le moment.'}</b></div>`}
    <details ${ouvrirCode ? 'open' : ''}><summary>J’ai déjà commencé : reprendre avec mon code</summary><form id="fr" class="row" style="margin-top:10px"><input id="code" maxlength="8" placeholder="Code à 6 caractères" autocomplete="off" style="text-transform:uppercase"><button class="btn sm" type="submit">Reprendre</button></form></details>`;
  const fd = $('#fd'); if (fd) fd.addEventListener('submit', (e) => { e.preventDefault(); commencer(); });
  $('#fr').addEventListener('submit', (e) => { e.preventDefault(); reprendre(); });
}
async function commencer() {
  const b = $('#fd button'); b.disabled = true;
  try {
    const nom = $('#nom').value.trim(), info = $('#info') ? $('#info').value.trim() : '';
    const d = await pub('/commencer', 'POST', { nom, info });
    T = d.token; memoriser(d.code);
    infos = { titre: exam.titre, candidat_nom: nom, code: d.code, duree_min: exam.duree_min, resultat_auto: exam.resultat_auto };
    questions = d.questions; ans = d.reponses || {}; offset = new Date(d.maintenant).getTime() - Date.now(); finLe = d.fin_le ? new Date(d.fin_le).getTime() : null;
    examen();
  } catch (e) { if (e.data && e.data.existe) accueilPublic(e.message, true); else { b.disabled = false; $('#er').textContent = e.message; } }
}
async function reprendre() {
  const code = $('#code').value.trim().toUpperCase();
  if (!code) return;
  try { const d = await pub('/reprendre', 'POST', { code }); T = d.token; infos = await perso(''); offset = new Date(infos.maintenant).getTime() - Date.now(); memoriser(infos.code); vue(); }
  catch (e) { toast(e.message); }
}

/* ----- Copie en cours ----- */
function vue() { if (infos.resultat) return resultat(); if (infos.statut === 'soumis' || infos.statut === 'corrige') return attente(); intro(); }
function intro() {
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:26px">${esc(infos.titre)}</h1><p class="center">Bonjour <b>${esc(infos.candidat_nom)}</b>, ta copie est en cours.</p>
    <p class="mut center">Ton code personnel</p><div class="code">${esc(infos.code || '')}</div>
    ${infos.fin_le ? `<p class="center">Il te reste du temps : le chronomètre a démarré à ton premier clic.</p>` : ''}
    <button class="btn" id="go" style="width:100%">Reprendre l’examen</button>`;
  $('#go').addEventListener('click', demarrer);
}
async function demarrer() {
  const b = $('#go'); b.disabled = true;
  try {
    const d = await perso('/demarrer', 'POST', {});
    questions = d.questions; ans = d.reponses || {}; offset = new Date(d.maintenant).getTime() - Date.now(); finLe = d.fin_le ? new Date(d.fin_le).getTime() : null;
    examen();
  } catch (e) {
    if (e.status === 409) { try { infos = await perso(''); } catch (_) { /* ignore */ } return vue(); }
    b.disabled = false; toast(e.message);
  }
}
function examen() {
  actif = true;
  barre.innerHTML = `<div class="bar" style="max-width:780px;margin:0 auto 16px"><span id="prog"></span><span id="sauv" class="mut"></span>${infos.code ? `<span class="mut">Code : <b>${esc(infos.code)}</b></span>` : ''}${finLe ? '<span class="timer" id="chrono" role="timer"></span>' : ''}</div>`;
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
  window.addEventListener('beforeunload', (e) => { if (actif && sale) { e.preventDefault(); e.returnValue = ''; } });
  document.addEventListener('visibilitychange', () => { if (actif && document.hidden) { sorties++; sale = true; } });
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
  try { await perso('/brouillon', 'POST', { reponses: ans, sorties }); if (s) s.textContent = 'Enregistré à ' + new Date().toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }); }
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
    const r = await perso('/soumettre', 'POST', { reponses: ans, sorties });
    actif = false; clearInterval(timer); barre.innerHTML = '';
    window.scrollTo(0, 0);
    if (r.resultat_immediat || r.deja) { infos = await perso(''); return vue(); }
    attente(tempsEcoule);
  } catch (e) {
    envoi = false;
    if (e.status === 400 && e.data && e.data.manquantes && !tempsEcoule) e.data.manquantes.forEach((id) => $('#q-' + id) && $('#q-' + id).classList.add('err'));
    toast(e.message);
    if (tempsEcoule) setTimeout(() => { envoi = false; rendre(true); }, 4000);
  }
}
function attente(tempsEcoule) {
  carte.innerHTML = `${entete}<h2 class="center">${tempsEcoule ? 'Temps écoulé : copie rendue' : 'Copie rendue'}</h2><p class="center">${esc(infos.titre)}</p>
    <p class="center">Merci ${esc(infos.candidat_nom)}. Ta copie sera corrigée par un examinateur.</p>
    <p class="mut center">Pour voir ton résultat plus tard, garde ce code ou ce lien :</p><div class="code">${esc(infos.code || '')}</div>
    <div class="row" style="justify-content:center"><button class="btn ghost" id="cp">Copier mon lien</button><button class="btn" id="rf">Actualiser</button></div>`;
  $('#cp').addEventListener('click', () => navigator.clipboard.writeText(urlCopie()).then(() => toast('Lien copié.'), () => toast(urlCopie())));
  $('#rf').addEventListener('click', async () => { try { infos = await perso(''); vue(); if (!infos.resultat) toast('Pas encore corrigé.'); } catch (e) { toast(e.message); } });
}
function resultat() {
  const r = infos.resultat, ok = r.pourcentage >= r.seuil;
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:24px">${esc(infos.titre)}</h1><p class="center">Résultat de <b>${esc(infos.candidat_nom)}</b> · code ${esc(infos.code || '')}</p>
    <div class="score">${r.note} <span style="font-size:24px">/ ${r.max}</span></div>
    <p class="center"><span class="pill" style="--c:${r.mention === 'Admis' ? '#8fbf6a' : r.mention === 'Ajourné' ? '#d4503c' : '#a3a88c'}">${esc(r.mention)}</span></p>
    <div class="track"><i style="width:${Math.min(100, r.pourcentage)}%"></i><b style="left:${r.seuil}%"></b></div>
    <p class="mut center">${r.pourcentage} % — seuil de réussite : ${r.seuil} % (${ok ? 'atteint' : 'non atteint'})</p>
    ${r.commentaire ? `<div class="card"><b>Commentaire de l’examinateur</b><pre style="margin-top:6px">${esc(r.commentaire)}</pre></div>` : ''}
    <h3 style="margin-top:22px">Détail</h3>${r.detail.map((d, i) => `<div class="card"><div class="row"><b style="flex:1">${i + 1}. ${esc(d.enonce)}</b><span>${d.obtenu} / ${d.points}</span></div>
      <p style="margin:6px 0 0"><i>${d.reponse ? esc(d.reponse) : 'Pas de réponse'}</i></p>${d.attendu ? `<p class="attendu">Bonne réponse : ${esc(d.attendu)}</p>` : ''}${d.explication ? `<p class="expl">${esc(d.explication)}</p>` : ''}${d.commentaire ? `<p class="mut">${esc(d.commentaire)}</p>` : ''}</div>`).join('')}`;
}
