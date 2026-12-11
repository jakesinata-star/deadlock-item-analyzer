// Deadlock Item Analyzer - protótipo
// Winrate real por herói (Deadlock API) + counters heurísticos das habilidades dos inimigos.

let DATA = null;
let me = null;
const enemies = new Set();
let slotFilter = "all";

const KINDS = ["cc", "silence", "slow", "dot", "sustain", "damage", "interrupt"];
const KIND_LABEL = {
  cc: "CC/stun",
  silence: "silence",
  slow: "slow",
  dot: "burn/DoT",
  sustain: "cura/escudo",
  damage: "dano",
  interrupt: "canal/ulti",
};
const COUNTER_LABEL = {
  cc: "resistência a CC",
  slow: "resistência a slow",
  dot: "resistência a espírito/DoT",
  sustain: "anti-cura",
  damage: "escudo/barreira",
  interrupt: "interrompe canal",
};
// escala de saturação por tipo: valor do item que já conta como "counter cheio"
const KIND_SCALE = { cc: 40, slow: 40, dot: 30, sustain: 35, damage: 200, interrupt: 1.5 };
const KIND_WEIGHT = { interrupt: 2.5 };
const SLOT_LABEL = { weapon: "Armas", vitality: "Vitalidade", spirit: "Espírito" };

const normMax = {}; // maior valor de cada ameaça entre todos os heróis (para normalizar)

function threatScore(hero, kind) {
  const v = hero.threats.totals[kind] || 0;
  return v / (normMax[kind] || 1);
}

function fmt(n) {
  return n >= 1e6 ? (n / 1e6).toFixed(1) + "M" : n >= 1e3 ? (n / 1e3).toFixed(1) + "k" : String(n);
}

async function init() {
  DATA = await (await fetch("data.json")).json();
  for (const k of KINDS) {
    normMax[k] = Math.max(...DATA.heroes.map((h) => h.threats.totals[k] || 0), 1);
  }
  renderHeroes();
  renderEnemies();
  renderFilters();
  renderResults();
}

function heroCard(h, cls, onclick) {
  const el = document.createElement("div");
  el.className = "hero " + (cls || "");
  el.innerHTML = `${h.icon ? `<img src="${h.icon}" alt="" loading="lazy">` : ""}<div class="name">${h.name}</div>`;
  el.onclick = onclick;
  return el;
}

function renderHeroes() {
  const box = document.getElementById("heroes");
  box.innerHTML = "";
  for (const h of DATA.heroes) {
    const el = heroCard(h, me && me.id === h.id ? "selected" : "", () => {
      me = h;
      renderHeroes();
      renderResults();
    });
    box.appendChild(el);
  }
}

function renderEnemies() {
  const box = document.getElementById("enemies");
  box.innerHTML = "";
  for (const h of DATA.heroes) {
    if (me && h.id === me.id) continue;
    const el = heroCard(h, enemies.has(h.id) ? "selected" : "", () => {
      if (enemies.has(h.id)) enemies.delete(h.id);
      else enemies.add(h.id);
      renderEnemies();
      renderEnemySummary();
      renderResults();
    });
    box.appendChild(el);
  }
}

function renderEnemySummary() {
  const box = document.getElementById("enemy-summary");
  box.innerHTML = "";
  const sel = DATA.heroes.filter((h) => enemies.has(h.id));
  const agg = {};
  for (const h of sel) {
    for (const k of KINDS) {
      const v = threatScore(h, k);
      if (v > 0.25) agg[k] = (agg[k] || 0) + v;
    }
  }
  for (const [k, v] of Object.entries(agg).sort((a, b) => b[1] - a[1])) {
    if (k === "damage") continue;
    const chip = document.createElement("span");
    chip.className = "threat";
    if (k === "interrupt") {
      const parts = sel
        .filter((h) => threatScore(h, k) > 0.25)
        .map((h) => `${h.name} (${((h.threats.sources || {}).interrupt || []).join(", ")})`);
      chip.textContent = `interromper: ${parts.join(" · ")}`;
    } else {
      chip.textContent = `${KIND_LABEL[k]} · ${sel.map((h) => h.name).filter((n, i, arr) => arr.indexOf(n) === i).join(", ")}`;
    }
    box.appendChild(chip);
  }
}

function renderFilters() {
  const box = document.getElementById("filters");
  box.innerHTML = "";
  const slots = ["all", ...new Set(DATA.items.map((i) => i.slot).filter(Boolean))];
  for (const s of slots) {
    const b = document.createElement("button");
    b.className = "filter" + (slotFilter === s ? " active" : "");
    b.textContent = s === "all" ? "Todos" : SLOT_LABEL[s] || s;
    b.onclick = () => { slotFilter = s; renderFilters(); renderResults(); };
    box.appendChild(b);
  }
}

function heroStats(hero) {
  const stats = DATA.stats[String(hero.id)] || {};
  const byTier = {};
  for (const item of DATA.items) {
    const s = stats[String(item.id)];
    if (!s || s.m < 200) continue;
    (byTier[item.tier] = byTier[item.tier] || []).push(s.w / s.m);
  }
  const tiers = {};
  for (const [t, wrs] of Object.entries(byTier)) {
    const avg = wrs.reduce((a, b) => a + b, 0) / wrs.length;
    const sd = Math.sqrt(wrs.reduce((a, b) => a + (b - avg) ** 2, 0) / wrs.length) || 0.02;
    tiers[t] = { avg, sd };
  }
  return { stats, tiers };
}

function rank() {
  if (!me) return [];
  const { stats, tiers } = heroStats(me);
  const sel = DATA.heroes.filter((h) => enemies.has(h.id));
  const out = [];

  for (const item of DATA.items) {
    if (slotFilter !== "all" && item.slot !== slotFilter) continue;
    const s = stats[String(item.id)];
    if (!s || s.m < 100) continue;
    const wr = s.w / s.m;
    const tier = tiers[item.tier] || { avg: 0.5, sd: 0.03 };
    const z = Math.max(-2, Math.min(3, (wr - tier.avg) / tier.sd));

    let counter = 0;
    const reasons = [];
    for (const enemy of sel) {
      const enemyKinds = KINDS.map((k) => ({ k, t: threatScore(enemy, k) }));
      const enemyMax = Math.max(...enemyKinds.map((x) => x.t), 0.01);
      for (const { k, t } of enemyKinds) {
        // só conta ameaças que são de fato relevantes para esse inimigo
        if (t < 0.25 || t < 0.45 * enemyMax || !item.counter[k]) continue;
        const gain = t * Math.min(item.counter[k] / KIND_SCALE[k], 1.5) * (KIND_WEIGHT[k] || 1);
        counter += gain;
        if (gain > 0.12 && k !== "damage") {
          const src = (enemy.threats.sources || {})[k] || [];
          reasons.push({ enemy: enemy.name, kind: k, gain, src: src[0] });
        }
      }
    }

    const score = 0;
    reasons.sort((a, b) => b.gain - a.gain);
    out.push({ item, score, z, wr, matches: s.m, counter, reasons: reasons.slice(0, 3) });
  }

  // normaliza o counter entre os itens para que ele pese de verdade no ranking
  const maxCounter = Math.max(...out.map((r) => r.counter), 0.0001);
  for (const r of out) {
    const c = r.counter / maxCounter;
    r.score = 0.5 * r.z + (sel.length ? 1.2 * c : 0);
  }
  return out.sort((a, b) => b.score - a.score);
}

function renderResults() {
  const box = document.getElementById("results");
  box.innerHTML = "";
  if (!me) {
    box.innerHTML = '<div class="empty">Escolha seu herói para começar.</div>';
    return;
  }
  const rows = rank();
  if (!rows.length) {
    box.innerHTML = '<div class="empty">Sem dados suficientes para esse filtro.</div>';
    return;
  }

  const group = (title, list, metric) => {
    if (!list.length) return;
    const h = document.createElement("div");
    h.className = "group-title";
    h.textContent = title;
    box.appendChild(h);
    for (const r of list) box.appendChild(itemRow(r, metric));
  };

  if (enemies.size) {
    const counters = [...rows]
      .filter((r) => r.reasons.length)
      .sort((a, b) => b.reasons[0].gain - a.reasons[0].gain)
      .slice(0, 10);
    group("Counters para os inimigos marcados", counters, "counter");
  }
  const best = [...rows].sort((a, b) => b.z - a.z).slice(0, 10);
  group(`Melhores por winrate com ${me.name}`, best, "z");
}

function itemRow(r, metric) {
  const it = r.item;
  const el = document.createElement("div");
  el.className = "item";
  const wrChip = `<span class="chip wr">winrate ${(r.wr * 100).toFixed(1)}% · ${fmt(r.matches)} partidas</span>`;
  const cChips = r.reasons
    .map((x) => {
      const extra = x.kind === "interrupt" && x.src ? ` (${x.src})` : "";
      return `<span class="chip counter">${COUNTER_LABEL[x.kind]}${extra} vs ${x.enemy}</span>`;
    })
    .join("");
  const metricHtml = metric === "counter"
    ? `<div class="score"><b>${r.counter.toFixed(2)}</b><span>counter</span></div>`
    : `<div class="score"><b>${r.z.toFixed(1)}</b><span>z winrate</span></div>`;
  el.innerHTML = `
    ${it.image ? `<img src="${it.image}" alt="">` : ""}
    <div>
      <div class="title">${it.name} <span class="tier t${it.tier}">T${it.tier}</span> <span class="cost">${it.cost}</span></div>
      <div class="why">${wrChip}${cChips}</div>
    </div>
    ${metricHtml}`;
  return el;
}

init();
