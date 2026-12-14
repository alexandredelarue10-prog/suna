// Bibliothèque publique des cours (cours publiés par les instructeurs). Lecture seule, sans compte.
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const carte = $('#carte'), id = new URLSearchParams(location.search).get('c');
const entete = '<div class="center"><div class="emb"></div><p class="mut" style="margin:0 0 12px">Examens de Suna · Cours</p></div>';
const dateLongue = (d) => new Date(d + 'T12:00:00').toLocaleDateString('fr-FR', { dateStyle: 'long' });
async function get(url) { const r = await fetch(url); const d = await r.json().catch(() => null); if (!r.ok) throw new Error((d && d.error) || 'Erreur ' + r.status); return d; }
let liste = [], cat = '';
(async function () {
  try { if (id) return detail(await get('api/cours-public/' + encodeURIComponent(id))); liste = await get('api/cours-public'); accueil(); }
  catch (e) { carte.innerHTML = `${entete}<p class="center">${esc(e.message)}</p><p class="center"><a href="cours.html" style="color:var(--or)">Voir tous les cours</a></p>`; }
})();
function accueil() {
  const cats = [...new Set(liste.map((c) => c.categorie).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'fr'));
  carte.innerHTML = `${entete}<h1 class="center" style="font-size:26px">Bibliothèque de cours</h1><input id="q" type="search" placeholder="Rechercher un cours…" aria-label="Rechercher">
    ${cats.length ? `<div class="chips" id="chips"><button class="on" data-c="">Tous</button>${cats.map((c) => `<button data-c="${esc(c)}">${esc(c)}</button>`).join('')}</div>` : ''}<div id="res"></div>`;
  $('#q').addEventListener('input', rendu);
  const ch = $('#chips'); if (ch) ch.addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; cat = b.dataset.c; ch.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); rendu(); });
  rendu();
}
function rendu() {
  const q = ($('#q').value || '').trim().toLowerCase();
  const l = liste.filter((c) => (!cat || c.categorie === cat) && (!q || `${c.titre} ${c.categorie} ${c.instructeur_nom} ${c.extrait}`.toLowerCase().includes(q)));
  $('#res').innerHTML = l.length ? l.map((c) => `<a class="card cours-card" href="cours.html?c=${c.id}"><h3>${esc(c.titre)}</h3><p class="mut" style="margin:0 0 6px">${c.categorie ? esc(c.categorie) + ' · ' : ''}${c.date_cours ? dateLongue(c.date_cours) + ' · ' : ''}${esc(c.instructeur_nom || '')}</p><p style="margin:0">${esc(c.extrait)}${c.extrait.length >= 170 ? '…' : ''}</p></a>`).join('')
    : '<p class="mut center">Aucun cours publié pour le moment.</p>';
}
function detail(c) {
  document.title = c.titre + ' — Examens de Suna';
  carte.innerHTML = `${entete}<p><a href="cours.html" style="color:var(--or)">← Tous les cours</a></p><h1 style="font-size:28px">${esc(c.titre)}</h1>
    <p class="mut">${c.categorie ? esc(c.categorie) + ' · ' : ''}${c.date_cours ? dateLongue(c.date_cours) + ' · ' : ''}par ${esc(c.instructeur_nom || '—')}</p><div class="md">${md(c.contenu)}</div>
    ${c.liens.length ? `<h3 style="margin-top:22px">Liens et ressources</h3><ul>${c.liens.map((l) => `<li><a href="${esc(l.url)}" target="_blank" rel="noopener noreferrer" style="color:var(--or)">${esc(l.titre)}</a></li>`).join('')}</ul>` : ''}`;
}
