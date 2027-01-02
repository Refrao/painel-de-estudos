/* ---------- importação do TEC (extensão "Erros do TEC") ----------
   Recebe { app:'tec-erros', erros, cads } pela ponte da extensão ou pelo arquivo e grava no caderno e nas baterias. */
const lerTec = () => { let v = {}; try { v = JSON.parse(localStorage.getItem('tec') || '{}'); } catch {}
  return { visto: {}, alias: {}, pend: {}, cads: {}, pendCads: {}, ...v }; };
const tec = lerTec();
const salvarTec = () => { try { localStorage.setItem('tec', JSON.stringify(tec)); } catch {} };
const digital = t => chaveTag(String(t || '')).slice(0, 300);
const numTec = id => /^q\d+$/.test(id) ? id.slice(1) : '';
const chaveAlias = r => `${chaveTag(r.mat || '')}|${chaveTag(r.ass || '')}`;
const ehFolha = n => !tudo.nodes.some(f => f.parent_id === n.id);
const idCaderno = url => String(url || '').match(/cadernos?\/(\d+)/i)?.[1] || '';

// o link do caderno já está no plano do dia: dele sai o código do tópico
function noDoCaderno(url) {
  const id = idCaderno(url);
  if (!id) return null;
  for (const ev of tudo.agenda) {
    for (const [, codigo, link] of String(ev.descricao).matchAll(/^([A-Z]\d{2}) [^:\n]*:\s*(https?:\S+)/gm)) {
      if (idCaderno(link) !== id) continue;
      const no = tudo.nodes.find(n => n.edital_id === ev.edital_id && n.nome.startsWith(codigo + ' '));
      if (no) return no;
    }
  }
  return null;
}
// tópico de uma questão: escolha já feita > questão igual em assunto > caderno do plano > nome idêntico
function noDaQuestao(r) {
  const k = chaveAlias(r);
  if (tec.alias[k] === 'nenhum') return 'nenhum';
  const escolhido = tudo.nodes.find(n => n.id === tec.alias[k]);
  if (escolhido) return escolhido;
  if (r.ass) {
    const ja = tudo.nodes.find(n => (n.questoes || []).some(q => q.tec && chaveAlias(q.tec) === k));
    if (ja) return ja;
  }
  const doPlano_ = noDoCaderno(r.url);
  if (doPlano_) return doPlano_;
  const iguais = tudo.nodes.filter(n => ehFolha(n) && chaveTag(partesNome(n).titulo) === chaveTag(r.ass || ''));
  return r.ass && iguais.length === 1 ? iguais[0] : null;
}

// campos do TEC no formato do caderno
function camposTec(r) {
  const alternativas = (r.alts || []).map(a => String(a.t));
  const indice = v => { const i = (r.alts || []).findIndex(a => a.l === v || a.t === v); return i < 0 ? undefined : i; };
  const c = { enunciado: r.enun || '', alternativas, gabarito: indice(r.gab), marcada: indice(r.marc), comProf: r.com || '', prof: r.prof || '',
    banca: [r.banca, r.ano].filter(Boolean).join(' '), tec: { mat: r.mat || '', ass: r.ass || '', orgao: r.orgao || '' } };
  return Object.fromEntries(Object.entries(c).filter(([, v]) => v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
}
const mesmaTec = r => q => (numTec(r.id) && idLimpo(q.ref) === numTec(r.id)) || q.uid === r.id
  || (!!r.enun && !!q.enunciado && digital(q.enunciado) === digital(r.enun));

// junta as datas e completa o que faltava, sem mexer no que foi escrito à mão
function juntar(q, r) {
  const novas = (r.ds || []).filter(d => !(q.datas || []).includes(d));
  const datas = [...(q.datas || []), ...novas].sort();
  const c = camposTec(r);
  const saida = { ...c, ...q, datas, vezes: Math.max(q.vezes || 1, r.v || 1) };
  for (const k of ['comProf', 'prof', 'marcada', 'gabarito']) if (c[k] !== undefined) saida[k] = c[k];
  if (!q.banca && c.banca) saida.banca = c.banca;
  if (novas.length) saida.dominado = false;
  return saida;
}

// devolve true quando o registro foi tratado (gravado ou ignorado); false = falta escolher o tópico
async function importarQuestao(r) {
  const igual = mesmaTec(r);
  const donos = tudo.nodes.filter(n => (n.questoes || []).some(igual));
  if (donos.length) {
    for (const n of donos) await atualizar('nodes', n.id, { questoes: n.questoes.map(q => igual(q) ? juntar(q, r) : q) });
    return true;
  }
  const no = noDaQuestao(r);
  if (no === 'nenhum') return true;
  if (!no) return false;
  const q = juntar({ assunto: padronizar(r.ass || r.mat || 'TEC'), ref: numTec(r.id), uid: r.id, motivo: '', comentario: '', erro: '', imagens: [], editais: [no.edital_id], vezes: 1, datas: [] }, r);
  await atualizar('nodes', no.id, { questoes: [...(no.questoes || []), q] });
  return true;
}

// soma no painel só o que foi resolvido desde o último registro; no mesmo dia, uma bateria só por caderno
async function registrarCaderno(c, base) {
  const total = c.res - base.res;
  if (total <= 0) return;
  const acertos = Math.min(total, Math.max(0, c.ac - base.ac));
  const hojeBat = tudo.baterias.find(b => b.id === base.bid && b.data === c.d && b.node_id === base.node);
  if (hojeBat) await atualizar('baterias', hojeBat.id, { total: hojeBat.total + total, acertos: hojeBat.acertos + acertos });
  else base.bid = (await inserir('baterias', { node_id: base.node, data: c.d, total, acertos, chutes: 0, minutos: 0 })).id;
  base.res = c.res; base.ac = c.ac;
}

let filaTec = Promise.resolve(), avisoTec = '';
// uma importação por vez, para duas mensagens não gravarem por cima uma da outra
const receberTec = dados => (filaTec = filaTec.then(() => processarTec(dados)).catch(e => console.warn('[tec]', e)));
async function processarTec(dados) {
  if (dados?.app !== 'tec-erros') throw new Error('Arquivo não é da extensão do TEC.');
  let mudou = 0;
  for (const r of dados.erros || []) {
    if (!r?.id) continue;
    const ja = tec.visto[r.id];
    if (ja && r.v <= ja.v && !(r.com && !ja.com)) continue; // nada novo (e o que foi excluído não volta)
    if (await importarQuestao(r)) { tec.visto[r.id] = { v: r.v, com: !!r.com }; delete tec.pend[r.id]; mudou++; }
    else if (JSON.stringify(tec.pend[r.id]) !== JSON.stringify(r)) { tec.pend[r.id] = r; mudou++; }
  }
  for (const c of dados.cads || []) {
    if (!c?.id) continue;
    const base = tec.cads[c.id];
    if (base?.ignorar) continue;
    if (base) {
      if (c.res > base.res && tudo.nodes.some(n => n.id === base.node)) { await registrarCaderno(c, base); mudou++; }
    } else if (c.res > 0 && JSON.stringify(tec.pendCads[c.id]) !== JSON.stringify(c)) { tec.pendCads[c.id] = c; mudou++; }
  }
  if (mudou) { salvarTec(); redesenharTec(); }
}
// não redesenha enquanto há algo sendo digitado
function redesenharTec() {
  const f = document.activeElement;
  if (!['caderno', 'plano'].includes(tab) || editQ !== null || editando || sessao || f?.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(f?.tagName)) return;
  desenhar();
}

// sugestões: tópicos cujo nome mais combina com o assunto e a matéria do TEC
function opcoesTopico(mat, ass, marcado) {
  const palavras = s => semAcento(s).split(/[^a-z0-9]+/).filter(p => p.length > 3);
  const pa = new Set(palavras(ass)), pm = new Set(palavras(mat));
  const folhasTec = tudo.nodes.filter(ehFolha).sort((a, b) => caminho(a).localeCompare(caminho(b), 'pt'));
  const nota = n => palavras(n.nome).filter(p => pa.has(p)).length * 3 + palavras(caminho(n)).filter(p => pm.has(p) || pa.has(p)).length;
  const melhores = folhasTec.map(n => [n, nota(n)]).filter(x => x[1]).sort((a, b) => b[1] - a[1]).slice(0, 5).map(x => x[0]);
  const op = n => `<option value="${n.id}" ${n.id === marcado ? 'selected' : ''}>${esc(caminho(n))}</option>`;
  return `<option value="">Escolha o tópico…</option>${melhores.length ? `<optgroup label="Sugestões">${melhores.map(op).join('')}</optgroup>` : ''}
    ${tudo.editais.map(e => `<optgroup label="${esc(e.nome)}">${folhasTec.filter(n => n.edital_id === e.id).map(op).join('')}</optgroup>`).join('')}
    <option value="nenhum">Não pertence a nenhum tópico (ignorar)</option>`;
}

function caixaTec() {
  const grupos = {};
  Object.values(tec.pend).forEach(r => (grupos[chaveAlias(r)] ||= []).push(r));
  const cads = Object.values(tec.pendCads), n = Object.keys(tec.pend).length;
  const linhas = Object.entries(grupos).map(([k, rs]) => `<div class="linha-tec"><div><strong>${esc(rs[0].ass || 'Sem assunto')}</strong><div class="mu">${esc(rs[0].mat)} · ${rs.length} ${rs.length === 1 ? 'questão' : 'questões'}</div></div>
    <select data-tec-alias="${esc(k)}" aria-label="Tópico de ${esc(rs[0].ass)}">${opcoesTopico(rs[0].mat, rs[0].ass)}</select></div>`).join('');
  const linhasCad = cads.map(c => `<div class="linha-tec" data-cad="${esc(c.id)}"><div><strong>${esc(c.cad || c.id)}</strong><div class="mu">Caderno: ${c.res} resolvidas, ${c.ac} certas, ${c.er} erradas</div></div>
    <div class="row"><select aria-label="Tópico do caderno">${opcoesTopico(c.mat, c.cad, noDoCaderno(c.url)?.id)}</select>
    <button data-tec="tudo">Registrar tudo</button><button data-tec="daqui">Só acompanhar daqui</button><button class="link mu" data-tec="ignorar">Ignorar</button></div></div>`).join('');
  return `<details class="card caixa-tec" ${n || cads.length || avisoTec ? 'open' : ''}><summary>Importar do TEC${n ? ` · ${n} sem tópico` : ''}${cads.length ? ` · ${cads.length} ${cads.length === 1 ? 'caderno novo' : 'cadernos novos'}` : ''}</summary>
    ${linhas}${linhasCad}
    ${cads.length || Object.keys(tec.cads).length ? '<p class="mu">Caderno resolvido no TEC é registrado sozinho: não lance a bateria dele à mão.</p>' : ''}
    <div class="row"><label class="anexar">Escolher arquivo JSON<input type="file" id="arq-tec" accept="application/json,.json"></label>
    <input id="colar-tec" placeholder="ou cole aqui o JSON" aria-label="Colar o JSON da extensão"></div>
    <div role="status">${esc(avisoTec)}</div></details>`;
}

async function importarTexto(texto) {
  try {
    const dados = JSON.parse(texto);
    avisoTec = '';
    document.activeElement?.blur();
    await receberTec(dados);
    const n = Object.keys(tec.pend).length;
    avisoTec = dados.app !== 'tec-erros' ? 'Arquivo não é da extensão do TEC.' : `Importado: ${(dados.erros || []).length} erro(s), ${(dados.cads || []).length} caderno(s)${n ? `, ${n} aguardando tópico` : ''}.`;
  } catch { avisoTec = 'Não consegui ler esse JSON.'; }
  desenhar();
}

document.addEventListener('change', async e => {
  const el = e.target;
  if (el.id === 'arq-tec' && el.files[0]) await importarTexto(await el.files[0].text());
  if (el.id === 'colar-tec' && el.value.trim()) await importarTexto(el.value);
  if (el.dataset.tecAlias != null && el.value) {
    const k = el.dataset.tecAlias;
    tec.alias[k] = el.value;
    const rs = Object.values(tec.pend).filter(r => chaveAlias(r) === k);
    el.disabled = true;
    for (const r of rs) if (await importarQuestao(r)) { tec.visto[r.id] = { v: r.v, com: !!r.com }; delete tec.pend[r.id]; }
    salvarTec(); desenhar();
  }
});
document.addEventListener('click', async e => {
  const b = e.target.closest('[data-tec]'); if (!b) return;
  const linha = b.closest('[data-cad]'), c = tec.pendCads[linha.dataset.cad], modo = b.dataset.tec, node = linha.querySelector('select').value;
  if (!c) return;
  if (modo === 'ignorar' || node === 'nenhum') tec.cads[c.id] = { ignorar: true };
  else {
    if (!node) return alert('Escolha o tópico do caderno.');
    const base = { node, res: modo === 'tudo' ? 0 : c.res, ac: modo === 'tudo' ? 0 : c.ac };
    b.disabled = true;
    await registrarCaderno(c, base);
    tec.cads[c.id] = base;
  }
  delete tec.pendCads[c.id]; salvarTec(); desenhar();
});

// ponte com a extensão: só responde depois que os dados do painel carregaram (e com login feito)
const sidTec = Math.random().toString(36).slice(2);
window.addEventListener('message', e => {
  if (e.source !== window || e.data?.src !== 'tec-bridge' || !tudo.editais.length) return;
  if (e.data.t === 'ping') window.postMessage({ src: 'tec-panel', t: 'pong', sid: sidTec }, '*');
  if (e.data.t === 'data') { let d; try { d = JSON.parse(e.data.json); } catch { return; } receberTec(d); }
});
