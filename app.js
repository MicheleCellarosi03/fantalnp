// =========================================================================
// LINK CSV UFFICIALI PREIMPOSTATI (Google Fogli Serie A2 2026/27)
// =========================================================================
const DEFAULT_URLS = {
  giocatori: "https://docs.google.com/spreadsheets/d/e/2PACX-1vQdifOSnngLOKih-2hsSMFoSv49Ys-51DC7j7TCrnTvXXvdw-orw05BMFmAXyuX5ICf4EJ6epvXufct/pub?gid=356367337&single=true&output=csv",
  partite: "https://docs.google.com/spreadsheets/d/e/2PACX-1vQdifOSnngLOKih-2hsSMFoSv49Ys-51DC7j7TCrnTvXXvdw-orw05BMFmAXyuX5ICf4EJ6epvXufct/pub?gid=1560983750&single=true&output=csv",
  notizie: "https://docs.google.com/spreadsheets/d/e/2PACX-1vQdifOSnngLOKih-2hsSMFoSv49Ys-51DC7j7TCrnTvXXvdw-orw05BMFmAXyuX5ICf4EJ6epvXufct/pub?gid=1650409017&single=true&output=csv"
};

// Ponte Google Apps Script per risultati, parziali 1Q-4Q, minutaggio e roster ufficiali LNP
const LIVE_BRIDGE_URL = "https://script.google.com/macros/s/AKfycbxL_sh_myEYUNYH9leI62jL1RGoRWWhtiiVNe1ORqaL6ATuFlmwn8pOleU7BmnbZDsHXg/exec";
const LIVE_REFRESH_MS = 30000; // 30 secondi durante le partite in corso
const TOTAL_ROUNDS = 38;       // Serie A2 a 20 squadre: 38 giornate (19 andata + 19 ritorno)
let liveRefreshTimer = null;

const MODULES = {
  "2-2-1": { G: 2, A: 2, C: 1 },
  "1-2-2": { G: 1, A: 2, C: 2 },
  "2-1-2": { G: 2, A: 1, C: 2 },
  "3-1-1": { G: 3, A: 1, C: 1 },
  "1-3-1": { G: 1, A: 3, C: 1 }
};

// Stato locale (salvato sul dispositivo, zero registrazione)
const state = {
  tab: "giornata",
  rosterSub: "infermeria", // infermeria | squadre
  injuryFilter: "ALL",     // ALL | OUT | GTD
  selectedTeam: "Tutte",
  searchQuery: "",
  statsSub: "giocatori",   // giocatori | coach | news
  statsSort: "fpt",        // fpt | prob | nome
  statsTeam: "Tutte",      // Tutte | nome squadra
  statsRole: "Tutti",      // Tutti | G | A | C
  newsCat: "Tutte",
  favOnly: false,
  module: localStorage.getItem("flnp_module") || "2-2-1",
  idealStrategy: localStorage.getItem("flnp_strategy") || "bilanciato",
  includeCoach: localStorage.getItem("flnp_coach") !== "false",
  idealSeed: Math.floor(Math.random() * 10000),
  lockedIds: JSON.parse(localStorage.getItem("flnp_locked") || "[]"),
  favPlayers: new Set(JSON.parse(localStorage.getItem("flnp_fav_p") || "[]")),
  favTeams: new Set(JSON.parse(localStorage.getItem("flnp_fav_t") || "[]")),
  urls: JSON.parse(localStorage.getItem("flnp_urls") || "null") || { ...DEFAULT_URLS },
  players: [],
  sheetMatches: [],        // Partite con probabili quintetti lette dal Google Foglio
  sheetRound: 13,          // Numero giornata presente nel Google Foglio
  selectedRound: 13,       // Giornata selezionata nel filtro
  matches: [],             // Partite attualmente visualizzate per selectedRound
  roundLoading: false,
  roundsCache: {},         // Cache in memoria per cambio giornata istantaneo
  news: [],
  lastSync: null
};

// Parser CSV robusto (gestisce virgole dentro virgolette e a capo \r\n)
function parseCSV(text) {
  const rows = [];
  let row = [];
  let cur = "";
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    const next = text[i + 1];
    if (inQuotes) {
      if (ch === '"' && next === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else {
      if (ch === '"') { inQuotes = true; }
      else if (ch === ',') { row.push(cur.trim()); cur = ""; }
      else if (ch === '\n' || ch === '\r') {
        if (ch === '\r' && next === '\n') i++;
        row.push(cur.trim());
        if (row.some(cell => cell !== "")) rows.push(row);
        row = [];
        cur = "";
      } else { cur += ch; }
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur.trim());
    if (row.some(cell => cell !== "")) rows.push(row);
  }
  if (rows.length < 2) return [];
  const headers = rows[0].map(h => h.toLowerCase().trim());
  return rows.slice(1).map(r => {
    const obj = {};
    headers.forEach((h, idx) => { obj[h] = (r[idx] || "").trim(); });
    return obj;
  });
}

function parseNum(val, fallback = 0) {
  if (val === undefined || val === null) return fallback;
  const cleaned = String(val)
    .trim()
    .replace(/[\u2212\u2013\u2014]/g, "-")
    .replace(/\s+/g, "")
    .replace(",", ".");
  if (cleaned === "" || cleaned === "-" || cleaned === "—" || cleaned.toLowerCase() === "n/a") return fallback;
  const n = Number(cleaned);
  if (!Number.isFinite(n)) return fallback;
  return Object.is(n, -0) ? 0 : n;
}

function formatFpt(val, withUnit = false) {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  const normalized = Object.is(val, -0) || Math.abs(val) < 0.05 ? 0 : val;
  const txt = normalized.toFixed(1);
  return withUnit ? `${txt} FPT` : txt;
}

async function fetchCSV(url) {
  if (!url) return [];
  const sep = url.includes("?") ? "&" : "?";
  const res = await fetch(`${url}${sep}_t=${Date.now()}`, { cache: "no-store" });
  if (!res.ok) throw new Error("HTTP " + res.status);
  const txt = await res.text();
  return parseCSV(txt);
}

async function loadAllData(forceToast = false) {
  const syncText = document.getElementById("syncText");
  const liveDot = document.getElementById("liveDot");
  syncText.textContent = "Aggiornamento dati in corso...";

  try {
    const [rawPlayers, rawMatches, rawNews] = await Promise.all([
      fetchCSV(state.urls.giocatori),
      fetchCSV(state.urls.partite).catch(() => []),
      fetchCSV(state.urls.notizie).catch(() => [])
    ]);

    const players = rawPlayers
      .filter(r => r.nome && r.squadra)
      .map(r => {
        const statoRaw = (r.stato || "TIT").toUpperCase();
        const stato = ["TIT", "GTD", "OUT"].includes(statoRaw) ? statoRaw : "TIT";
        const defaultProb = stato === "OUT" ? 0 : (stato === "GTD" ? 50 : 100);
        return {
          id: r.id || (r.squadra + "_" + r.nome).toLowerCase().replace(/\s+/g, "_"),
          nome: r.nome,
          squadra: r.squadra,
          ruolo: (r.ruolo || "G").toUpperCase(),
          media_fpt: parseNum(r.media_fpt !== undefined && r.media_fpt !== "" ? r.media_fpt : (r.media_ftp ?? r.fpt ?? r.ftp), null),
          ultime_3: parseNum(r.ultime_3 !== undefined && r.ultime_3 !== "" ? r.ultime_3 : (r.u3 ?? r.fpt_ultime ?? r.forma), null),
          crediti: parseNum(r.crediti || r.cr, null),
          stato,
          prob_gioco: parseNum(r.prob_gioco, defaultProb),
          note_fisiche: r.note_fisiche || ""
        };
      });

    const sheetMatches = rawMatches
      .filter(r => r.casa && r.trasferta)
      .map(r => ({
        id: r.id_partita || (r.casa + "_" + r.trasferta),
        data_ora: r.data_ora || "Prossimo turno",
        casa: r.casa,
        trasferta: r.trasferta,
        quintetto_casa: (r.quintetto_casa || "").split(",").map(s => s.trim()).filter(Boolean),
        quintetto_trasferta: (r.quintetto_trasferta || "").split(",").map(s => s.trim()).filter(Boolean),
        roster_casa: [],
        roster_trasferta: [],
        risultato: r.risultato || "",
        stato_partita: (r.stato_partita || "").toLowerCase(),
        round: parseInt(r.round, 10) || 13,
        quarti: [],
        clock: "",
        period: ""
      }));

    const news = rawNews
      .filter(r => r.titolo)
      .map(r => {
        const rawCat = (r.categoria || "").trim();
        const categoria = (!rawCat || rawCat.toLowerCase() === "infermeria") ? "Generale" : rawCat;
        return {
          data: r.data || "",
          squadra: r.squadra || "Serie A2",
          categoria,
          titolo: r.titolo,
          testo: r.testo || ""
        };
      });

    state.players = players;
    state.sheetMatches = sheetMatches;
    state.sheetRound = sheetMatches.find(m => m.round)?.round || 13;
    if (!state.selectedRound) state.selectedRound = state.sheetRound;
    state.roundsCache = {};
    state.news = news;
    state.lastSync = new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });

    // Carica la giornata selezionata (default: giornata attuale del Google Foglio)
    await loadRoundMatches(state.selectedRound, true);
    scheduleLiveAutoRefresh();

    localStorage.setItem("flnp_cache_v1", JSON.stringify({
      players, matches: state.matches, sheetMatches, sheetRound: state.sheetRound, news, lastSync: state.lastSync
    }));

    liveDot.style.background = "var(--green)";
    syncText.textContent = `Live Google Fogli • ${players.length} profili • Agg. ${state.lastSync}`;
  } catch (err) {
    const cached = localStorage.getItem("flnp_cache_v1");
    if (cached) {
      const c = JSON.parse(cached);
      state.players = c.players || [];
      state.matches = c.matches || [];
      state.sheetMatches = c.sheetMatches || c.matches || [];
      state.sheetRound = c.sheetRound || 13;
      state.selectedRound = state.sheetRound;
      state.news = c.news || [];
      state.lastSync = c.lastSync || "--:--";
      liveDot.style.background = "var(--yellow)";
      syncText.textContent = `Modalità offline (ultimo agg. ${state.lastSync})`;
    } else {
      liveDot.style.background = "var(--red)";
      syncText.textContent = "Errore di connessione al Google Foglio. Tocca Aggiorna.";
    }
  }
  render();
}

function normTeamName(s) {
  return String(s || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9\s]/g, " ").replace(/\s+/g, " ").trim();
}

function teamMatchesLNP(sheetTeam, lnpTeam) {
  const a = normTeamName(sheetTeam);
  const b = normTeamName(lnpTeam);
  if (!a || !b) return false;
  if (b.includes(a) || a.includes(b)) return true;
  const words = a.split(" ").filter(w => w.length >= 4);
  return words.some(w => b.includes(w));
}

// Mappa il nome ufficiale LNP al nome breve usato nel Google Foglio (se presente)
function resolveSheetTeamName(lnpName) {
  const teams = getTeams();
  const matched = teams.find(t => teamMatchesLNP(t, lnpName));
  return matched || lnpName;
}

// Scarica i dati ufficiali LNP di una specifica giornata (Ponte Apps Script + fallback diretto LNP)
async function fetchRoundFromLNP(roundNum) {
  let rows = null;

  // 1. Ponte Live Apps Script (include parziali 1Q-4Q, minutaggio live e roster ufficiali da tabellino)
  if (LIVE_BRIDGE_URL) {
    try {
      const bridgeUrl = `${LIVE_BRIDGE_URL}?round=${encodeURIComponent(roundNum)}&_t=${Date.now()}`;
      const res = await fetch(bridgeUrl, { cache: "no-store" });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data) && data.length > 0) {
          rows = data.map(r => ({
            gameid: r.gameid || "",
            casa: r.casa || r.teamname_home || "",
            trasferta: r.trasferta || r.teamname_away || "",
            score_home: Number(r.score_home || 0),
            score_away: Number(r.score_away || 0),
            status: String(r.status || r.game_status || "").toLowerCase(),
            date: r.date || "",
            time: r.time || "",
            quarti: Array.isArray(r.quarti) ? r.quarti : [],
            clock: r.clock ? String(r.clock).trim() : "",
            period: r.period ? String(r.period).trim() : "",
            roster_casa: Array.isArray(r.roster_casa) ? r.roster_casa : [],
            roster_trasferta: Array.isArray(r.roster_trasferta) ? r.roster_trasferta : []
          }));
        }
      }
    } catch (e) {
      // Fallback diretto LNP
    }
  }

  // 2. Fallback diretto lnpstat.domino.it (o integrazione date/orari se mancanti nel ponte)
  if (!rows || rows.some(r => !r.date && !r.time)) {
    try {
      const url = `https://lnpstat.domino.it/getstatisticsfiles?task=schedule&year=x2627&league=ita2&round=${encodeURIComponent(roundNum)}&_t=${Date.now()}`;
      const res = await fetch(url, { cache: "no-store" });
      if (res.ok) {
        const direct = await res.json();
        if (Array.isArray(direct) && direct.length > 0) {
          if (!rows) {
            rows = direct.map(r => ({
              gameid: r.gameid || "",
              casa: r.teamname_home || "",
              trasferta: r.teamname_away || "",
              score_home: Number(r.score_home || 0),
              score_away: Number(r.score_away || 0),
              status: String(r.game_status || "").toLowerCase(),
              date: r.date || "",
              time: r.time || "",
              quarti: [],
              clock: "",
              period: "",
              roster_casa: [],
              roster_trasferta: []
            }));
          } else {
            rows.forEach(item => {
              const d = direct.find(x => (item.gameid && x.gameid === item.gameid) || (teamMatchesLNP(item.casa, x.teamname_home) && teamMatchesLNP(item.trasferta, x.teamname_away)));
              if (d) {
                if (!item.date && d.date) item.date = d.date;
                if (!item.time && d.time) item.time = d.time;
              }
            });
          }
        }
      }
    } catch (e) {}
  }

  return rows || [];
}

async function loadRoundMatches(roundNum, forceRefresh = false) {
  const rNum = Math.max(1, Math.min(TOTAL_ROUNDS, parseInt(roundNum, 10) || state.sheetRound || 13));
  state.selectedRound = rNum;

  // Se abbiamo già in cache questa giornata (e non ha partite LIVE), usa subito la cache
  if (!forceRefresh && state.roundsCache[rNum] && !state.roundsCache[rNum].some(m => m.stato_partita === "live")) {
    state.matches = state.roundsCache[rNum];
    state.roundLoading = false;
    return;
  }

  const lnpRows = await fetchRoundFromLNP(rNum);
  const isSheetRound = (rNum === state.sheetRound && state.sheetMatches.length > 0);
  let built = [];

  if (isSheetRound) {
    // Giornata del Google Foglio: mantieni probabili quintetti + applica risultati/quarti/live/roster reali LNP
    built = state.sheetMatches.map(m => {
      const copy = { ...m, quarti: [], clock: "", period: "", roster_casa: [], roster_trasferta: [] };
      const found = lnpRows.find(r =>
        teamMatchesLNP(copy.casa, r.casa) &&
        teamMatchesLNP(copy.trasferta, r.trasferta)
      );
      if (found) {
        const isPlayedOrLive = found.score_home > 0 || found.score_away > 0 ||
          ["live", "ended", "final", "finished"].includes(found.status);
        if (isPlayedOrLive) {
          copy.risultato = `${found.score_home} - ${found.score_away}`;
          copy.stato_partita = found.status === "live" ? "live" : "finale";
          copy.quarti = found.quarti || [];
          copy.clock = found.clock || "";
          copy.period = found.period || "";
          copy.roster_casa = found.roster_casa || [];
          copy.roster_trasferta = found.roster_trasferta || [];
        }
        if ((!copy.data_ora || copy.data_ora === "Prossimo turno") && (found.date || found.time)) {
          copy.data_ora = [found.date, found.time].filter(Boolean).join(" ");
        }
      }
      return copy;
    });
  } else {
    // Altre giornate (precedenti o successive): costruisci direttamente dal calendario ufficiale LNP
    built = lnpRows.map(r => {
      const isPlayedOrLive = r.score_home > 0 || r.score_away > 0 ||
        ["live", "ended", "final", "finished"].includes(r.status);
      return {
        id: r.gameid || `${r.casa}_${r.trasferta}`,
        data_ora: [r.date, r.time].filter(Boolean).join(" ") || `Giornata ${rNum}`,
        casa: resolveSheetTeamName(r.casa),
        trasferta: resolveSheetTeamName(r.trasferta),
        quintetto_casa: [],
        quintetto_trasferta: [],
        roster_casa: r.roster_casa || [],
        roster_trasferta: r.roster_trasferta || [],
        risultato: isPlayedOrLive ? `${r.score_home} - ${r.score_away}` : "",
        stato_partita: r.status === "live" ? "live" : (isPlayedOrLive ? "finale" : "programmata"),
        round: rNum,
        quarti: r.quarti || [],
        clock: r.clock || "",
        period: r.period || ""
      };
    });
  }

  state.matches = built;
  state.roundsCache[rNum] = built;
  state.roundLoading = false;
}

async function selectRound(roundNum) {
  const rNum = Math.max(1, Math.min(TOTAL_ROUNDS, parseInt(roundNum, 10) || 1));
  if (rNum === state.selectedRound && state.matches.length > 0) return;
  state.selectedRound = rNum;
  state.roundLoading = true;
  render();
  await loadRoundMatches(rNum, false);
  scheduleLiveAutoRefresh();
  render();
}

// Auto-aggiornamento ogni 30 secondi quando ci sono partite LIVE nella giornata selezionata
function scheduleLiveAutoRefresh() {
  if (liveRefreshTimer) {
    clearInterval(liveRefreshTimer);
    liveRefreshTimer = null;
  }
  const hasLive = state.matches.some(m => m.stato_partita === "live");
  if (!hasLive) return;

  liveRefreshTimer = setInterval(async () => {
    await loadRoundMatches(state.selectedRound, true);
    state.lastSync = new Date().toLocaleTimeString("it-IT", { hour: "2-digit", minute: "2-digit" });
    const syncText = document.getElementById("syncText");
    if (syncText) {
      syncText.textContent = `🔴 Live LNP • Giornata ${state.selectedRound} • Agg. ${state.lastSync}`;
    }
    if (state.tab === "giornata") {
      render();
    }
    if (!state.matches.some(m => m.stato_partita === "live")) {
      clearInterval(liveRefreshTimer);
      liveRefreshTimer = null;
    }
  }, LIVE_REFRESH_MS);
}

// Preferiti in locale
function saveFavs() {
  localStorage.setItem("flnp_fav_p", JSON.stringify([...state.favPlayers]));
  localStorage.setItem("flnp_fav_t", JSON.stringify([...state.favTeams]));
}
function toggleFavPlayer(id, ev) {
  if (ev) ev.stopPropagation();
  if (state.favPlayers.has(id)) state.favPlayers.delete(id);
  else state.favPlayers.add(id);
  saveFavs();
  render();
}
function toggleFavTeam(team, ev) {
  if (ev) ev.stopPropagation();
  if (state.favTeams.has(team)) state.favTeams.delete(team);
  else state.favTeams.add(team);
  saveFavs();
  render();
}
function toggleFavOnly() {
  state.favOnly = !state.favOnly;
  document.getElementById("favFilterBtn").classList.toggle("active", state.favOnly);
  render();
}

function isFavPlayer(p) {
  return state.favPlayers.has(p.id) || state.favTeams.has(p.squadra);
}

function getTeams() {
  return [...new Set(state.players.map(p => p.squadra))].sort();
}

const IDEAL_STRATEGIES = {
  sicuro: {
    id: "sicuro",
    label: "🛡️ Sicuro",
    mixLabel: "3 Top + 2 Media • Zero GTD",
    desc: "Esclude i giocatori GTD e punta su titolari solidi con alta media stagionale e fattore campo.",
    allowGtd: false,
    slotPlan: ["TOP", "TOP", "TOP", "MEDIA", "MEDIA"],
    u3Weight: 0.25,
    homeBonus: 1.6,
    starterBonus: 2.0,
    injuryTeammateBonus: 0.8,
    jitterScale: 1.2
  },
  bilanciato: {
    id: "bilanciato",
    label: "⚖️ Bilanciato",
    mixLabel: "2 Top + 2 Media + 1 Scommessa",
    desc: "Equilibrio naturale tra fasce di rendimento: 2 certezze, 2 fascia media e 1 scommessa ad alto potenziale.",
    allowGtd: true,
    slotPlan: ["TOP", "TOP", "MEDIA", "MEDIA", "SCOMMESSA"],
    u3Weight: 0.45,
    homeBonus: 1.5,
    starterBonus: 1.8,
    injuryTeammateBonus: 1.6,
    jitterScale: 1.6
  },
  forma: {
    id: "forma",
    label: "📈 Forma U3",
    mixLabel: "2 Top + 1 Media + 2 Scommesse",
    desc: "Pesa molto le ultime 3 gare (U3) e spinge chi guadagna minuti grazie a compagni OUT nello stesso ruolo.",
    allowGtd: true,
    slotPlan: ["TOP", "TOP", "MEDIA", "SCOMMESSA", "SCOMMESSA"],
    u3Weight: 0.80,
    homeBonus: 1.3,
    starterBonus: 1.5,
    injuryTeammateBonus: 2.4,
    jitterScale: 1.8
  }
};

// Hash deterministico per variare le scelte senza mai bloccarsi sull'ordine alfabetico
function seededJitter(str, seed) {
  let h = (seed || 1) * 2654435761;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 2246822519);
  }
  return ((h >>> 0) % 1000) / 1000; // 0.000 .. 0.999
}

// Costruisce il contesto reale della giornata: Casa/Trasferta, Probabili Quintetti, Compagni OUT per ruolo
function buildRoundContext() {
  const refMatches = state.sheetMatches.length > 0 ? state.sheetMatches : state.matches;
  const homeTeams = [];
  const awayTeams = [];
  const starterIds = new Set();

  refMatches.forEach(m => {
    if (m.casa) homeTeams.push(m.casa);
    if (m.trasferta) awayTeams.push(m.trasferta);
    (m.quintetto_casa || []).forEach(n => {
      const p = matchPlayerBySurname(m.casa, n);
      if (p) starterIds.add(p.id);
    });
    (m.quintetto_trasferta || []).forEach(n => {
      const p = matchPlayerBySurname(m.trasferta, n);
      if (p) starterIds.add(p.id);
    });
  });

  const injuredByTeamRole = {};
  state.players.forEach(p => {
    if (p.ruolo === "COACH" || p.stato !== "OUT") return;
    if (/non più a roster|svincolato/i.test(p.note_fisiche || "")) return;
    const key = normTeamName(p.squadra) + "|" + p.ruolo;
    injuredByTeamRole[key] = (injuredByTeamRole[key] || 0) + 1;
  });

  return { homeTeams, awayTeams, starterIds, injuredByTeamRole };
}

function getPlayerRoundContext(p, ctx) {
  const isHome = ctx.homeTeams.some(t => teamMatchesLNP(p.squadra, t));
  const isAway = !isHome && ctx.awayTeams.some(t => teamMatchesLNP(p.squadra, t));
  const isStarter = ctx.starterIds.has(p.id);
  const teammateOutCount = ctx.injuredByTeamRole[normTeamName(p.squadra) + "|" + p.ruolo] || 0;
  const trendDelta = (p.ultime_3 !== null && p.media_fpt !== null)
    ? +(p.ultime_3 - p.media_fpt).toFixed(1)
    : null;
  return { isHome, isAway, isStarter, teammateOutCount, trendDelta };
}

// Stima automatica delle fasce (TOP / MEDIA / SCOMMESSA) ruolo per ruolo dai FPT reali
function buildRoleTierStats(avail) {
  const stats = {};
  ["G", "A", "C"].forEach(role => {
    const list = avail.filter(p => p.ruolo === role);
    const fpts = list
      .map(p => p.media_fpt)
      .filter(v => v !== null && Number.isFinite(v))
      .sort((a, b) => b - a);
    const avgFpt = fpts.length ? fpts.reduce((a, b) => a + b, 0) / fpts.length : 10.0;
    const p25 = fpts.length ? fpts[Math.floor((fpts.length - 1) * 0.25)] : 14.0;
    const p70 = fpts.length ? fpts[Math.floor((fpts.length - 1) * 0.70)] : 7.0;
    stats[role] = { avgFpt, p25, p70, count: fpts.length };
  });
  return stats;
}

function classifyAutoTier(p, roleStat) {
  if (p.media_fpt === null || !Number.isFinite(p.media_fpt)) return "SCOMMESSA";
  if (p.media_fpt >= roleStat.p25) return "TOP";
  if (p.media_fpt >= roleStat.p70) return "MEDIA";
  return "SCOMMESSA";
}

function buildPlayerReasons(p, pCtx) {
  const reasons = [];
  if (pCtx.isHome) reasons.push("🏠 In casa");
  if (pCtx.isStarter) reasons.push("🔥 Quintetto");
  if (pCtx.trendDelta !== null && pCtx.trendDelta >= 1.5) {
    reasons.push(`📈 +${pCtx.trendDelta.toFixed(1)} U3`);
  }
  if (pCtx.teammateOutCount > 0) reasons.push("🚑 Più minuti (OUT)");
  if (reasons.length === 0 && p.media_fpt !== null) {
    reasons.push(p.media_fpt >= 12 ? "⭐ Rendimento alto" : "📊 Solido");
  }
  return reasons.slice(0, 3);
}

// Calcolo punteggio prestazione attesa e punteggio di selezione per fascia/strategia
function scoreCandidate(p, targetTier, strat, roleStat, ctx, hasStats) {
  if (p.stato === "OUT") return { exp: -999, rankScore: -999, reasons: [] };
  const pCtx = getPlayerRoundContext(p, ctx);
  const baseFpt = p.media_fpt !== null ? p.media_fpt : roleStat.avgFpt;
  const recentBoost = (p.ultime_3 !== null && p.media_fpt !== null)
    ? (p.ultime_3 - p.media_fpt) * strat.u3Weight
    : (p.ultime_3 !== null ? (p.ultime_3 - roleStat.avgFpt) * (strat.u3Weight * 0.7) : 0);

  const homeAdd = pCtx.isHome ? strat.homeBonus : (pCtx.isAway ? -0.4 : 0);
  const starterAdd = pCtx.isStarter ? strat.starterBonus : 0;
  const injuryAdd = pCtx.teammateOutCount > 0
    ? strat.injuryTeammateBonus * Math.min(2, pCtx.teammateOutCount)
    : 0;

  const probFactor = Math.max(0.25, (p.prob_gioco || 0) / 100);
  const statusPenalty = p.stato === "GTD" ? 0.78 : 1.0;
  const favBoost = state.favPlayers.has(p.id) ? 0.35 : 0;

  const exp = +((baseFpt + recentBoost + homeAdd + starterAdd + injuryAdd) * probFactor * statusPenalty + favBoost).toFixed(2);

  let rankScore = exp;
  if (targetTier === "SCOMMESSA") {
    const surge = pCtx.trendDelta !== null ? Math.max(0, pCtx.trendDelta) * 1.45 : 0;
    const u3Momentum = p.ultime_3 !== null ? p.ultime_3 * 0.35 : baseFpt * 0.25;
    rankScore = (u3Momentum + surge + homeAdd + starterAdd + injuryAdd * 1.35 + favBoost) * probFactor * statusPenalty;
  } else if (targetTier === "MEDIA") {
    const stability = pCtx.trendDelta !== null && pCtx.trendDelta >= -1.0 ? 0.9 : 0;
    rankScore = exp + stability;
  }

  const jitter = seededJitter(p.id + "_" + targetTier + "_" + strat.id, state.idealSeed) * (hasStats ? strat.jitterScale : 6.0);
  return {
    exp,
    rankScore: +(rankScore + jitter).toFixed(2),
    reasons: buildPlayerReasons(p, pCtx),
    pCtx
  };
}

function regenerateIdeal() {
  state.idealSeed = (state.idealSeed + 137) % 99991;
  render();
}

function computeIdealLineup() {
  const req = MODULES[state.module] || MODULES["2-2-1"];
  const strat = IDEAL_STRATEGIES[state.idealStrategy] || IDEAL_STRATEGIES.bilanciato;
  const ctx = buildRoundContext();

  const allNonOut = state.players.filter(p => p.ruolo !== "COACH" && p.stato !== "OUT");
  const avail = strat.allowGtd ? allNonOut : allNonOut.filter(p => p.stato !== "GTD");
  const hasStats = avail.some(p => p.media_fpt !== null || p.ultime_3 !== null);
  const roleStats = buildRoleTierStats(allNonOut);

  const locked = state.lockedIds
    .map(id => allNonOut.find(p => p.id === id))
    .filter(Boolean);

  const picked = [];
  const usedTeams = new Set();
  const counts = { G: 0, A: 0, C: 0 };

  locked.forEach(p => {
    if (counts[p.ruolo] < req[p.ruolo]) {
      const rs = roleStats[p.ruolo] || { avgFpt: 10, p25: 14, p70: 7 };
      const autoTier = classifyAutoTier(p, rs);
      const sc = scoreCandidate(p, autoTier, strat, rs, ctx, hasStats);
      picked.push({
        ...p,
        locked: true,
        tier: autoTier,
        exp: sc.exp,
        reasons: sc.reasons
      });
      counts[p.ruolo]++;
      usedTeams.add(p.squadra);
    }
  });

  const remainingSlots = [];
  ["G", "A", "C"].forEach(role => {
    const needed = req[role] - counts[role];
    for (let i = 0; i < needed; i++) remainingSlots.push(role);
  });

  // Associa agli slot liberi il piano di fasce della strategia (TOP / MEDIA / SCOMMESSA)
  const planTail = strat.slotPlan.slice(Math.max(0, strat.slotPlan.length - remainingSlots.length));
  const slotTiers = remainingSlots.map((role, idx) => ({
    role,
    tier: planTail[idx] || "MEDIA"
  }));

  slotTiers.forEach(({ role, tier }) => {
    const rs = roleStats[role] || { avgFpt: 10, p25: 14, p70: 7 };
    const baseRolePool = avail.filter(p => p.ruolo === role && !picked.some(x => x.id === p.id));
    if (baseRolePool.length === 0) return;

    // 1. Cerca nella fascia stimata (TOP/MEDIA/SCOMMESSA) evitando squadre già usate
    let candidates = baseRolePool.filter(p => !usedTeams.has(p.squadra) && classifyAutoTier(p, rs) === tier);
    // 2. Fallback: stessa fascia anche se squadra già usata
    if (candidates.length === 0) {
      candidates = baseRolePool.filter(p => classifyAutoTier(p, rs) === tier);
    }
    // 3. Fallback: qualsiasi fascia nel ruolo da squadra libera
    if (candidates.length === 0) {
      candidates = baseRolePool.filter(p => !usedTeams.has(p.squadra));
    }
    // 4. Fallback estremo: qualsiasi giocatore disponibile nel ruolo
    if (candidates.length === 0) {
      candidates = baseRolePool;
    }

    const scored = candidates.map(p => {
      const sc = scoreCandidate(p, tier, strat, rs, ctx, hasStats);
      return {
        ...p,
        locked: false,
        tier,
        exp: sc.exp,
        rankScore: sc.rankScore,
        reasons: sc.reasons
      };
    }).sort((a, b) => b.rankScore - a.rankScore);

    const chosen = scored[0];
    if (chosen) {
      picked.push(chosen);
      usedTeams.add(chosen.squadra);
    }
  });

  // Capitano: il giocatore con expected score più alto (preferendo i TOP)
  let capId = null;
  if (picked.length > 0) {
    const tops = picked.filter(p => p.tier === "TOP");
    const bestPool = tops.length ? tops : picked;
    const best = [...bestPool].sort((a, b) => b.exp - a.exp)[0];
    capId = best.id;
  }

  // Allenatore consigliato: premia il fattore campo (in casa) e disponibilità
  let bestCoach = null;
  if (state.includeCoach) {
    const coaches = state.players
      .filter(p => p.ruolo === "COACH" && p.stato !== "OUT" && (strat.allowGtd || p.stato !== "GTD"))
      .map(c => {
        const isHome = ctx.homeTeams.some(t => teamMatchesLNP(c.squadra, t));
        const prob = (c.prob_gioco || 0) / 100;
        const statusPen = c.stato === "GTD" ? 0.75 : 1.0;
        const fav = state.favTeams.has(c.squadra) || state.favPlayers.has(c.id) ? 0.5 : 0;
        const jitter = seededJitter(c.id + "_coach_" + strat.id, state.idealSeed) * 1.6;
        return {
          ...c,
          isHome,
          rankScore: ((isHome ? 3.0 : 1.0) + fav + jitter) * prob * statusPen
        };
      })
      .sort((a, b) => b.rankScore - a.rankScore);
    bestCoach = coaches[0] || null;
  }

  return { picked, capId, bestCoach, hasStats, strat };
}

// Trova un giocatore dal nome o cognome nel quintetto/tabellino partita
function matchPlayerBySurname(team, nameOrSurname) {
  const raw = String(nameOrSurname || "").toLowerCase().trim();
  if (!raw) return null;
  const parts = raw.split(/\s+/).filter(Boolean);
  const last = parts[parts.length - 1];
  return state.players.find(p => {
    if (p.squadra !== team) return false;
    const pn = p.nome.toLowerCase();
    return pn.includes(raw) || raw.includes(pn) || (last && last.length >= 3 && pn.includes(last));
  });
}

// =========================================================================
// RENDERING DELLE 4 TAB
// =========================================================================
function setTab(tab) {
  state.tab = tab;
  document.querySelectorAll(".nav-btn").forEach(b => {
    b.classList.toggle("active", b.dataset.tab === tab);
  });
  render();
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function render() {
  const root = document.getElementById("appContent");
  if (state.tab === "giornata") root.innerHTML = renderGiornata();
  else if (state.tab === "roster") root.innerHTML = renderRoster();
  else if (state.tab === "consigliere") root.innerHTML = renderConsigliere();
  else if (state.tab === "stats") root.innerHTML = renderStats();
}

function parsePeriodNumber(periodStr) {
  const s = String(periodStr || "").trim().toUpperCase();
  if (!s) return null;
  const qm = s.match(/^([1-4])[°º]?\s*(?:Q|QUARTO)?$/);
  if (qm) return parseInt(qm[1], 10);
  const ot = s.match(/^(?:OT|SUPP|SUPPLEMENTARE)\s*(\d*)$/);
  if (ot) return 4 + (ot[1] ? parseInt(ot[1], 10) : 1);
  return null;
}

// Controllo di coerenza sui dati live: evita quarti/orari incoerenti
function validateLiveMatchMeta(m) {
  const quarti = Array.isArray(m.quarti) ? m.quarti.filter(Boolean) : [];
  let pNum = parsePeriodNumber(m.period);
  let clock = String(m.clock || "").trim();

  // Verifica formato cronometro (00:00 .. 10:00 in Serie A2)
  if (clock && !/^(?:0?\d|10):[0-5]\d$/.test(clock)) {
    clock = "";
  }

  // Controllo coerenza tra numero di parziali presenti e quarto dichiarato
  if (pNum !== null && quarti.length > 0) {
    // Se ci sono N parziali, il quarto attivo può essere solo N o N+1
    if (pNum < quarti.length || pNum > quarti.length + 1) {
      pNum = quarti.length;
      clock = "";
    }
  } else if (pNum === null && quarti.length > 0) {
    pNum = quarti.length;
  }

  const label = pNum !== null ? (pNum <= 4 ? `${pNum}°Q` : `OT${pNum - 4}`) : "";
  return { pNum, label, clock, quarti };
}

function renderQuartersBar(m) {
  const isLive = m.stato_partita === "live";
  const { pNum, quarti } = validateLiveMatchMeta(m);
  if (quarti.length === 0) return "";

  const totalCols = Math.max(4, quarti.length, pNum || 0);
  const activeIdx = isLive && pNum !== null ? pNum - 1 : -1;
  const cols = [];
  for (let i = 0; i < totalCols; i++) {
    const lbl = i < 4 ? `${i + 1}°Q` : `OT${i - 3}`;
    const val = quarti[i] ? quarti[i].replace(/\s*-\s*/, " - ") : "—";
    const isCurrent = isLive && i === activeIdx;
    cols.push(`
      <div style="text-align:center;padding:5px 4px;border-radius:8px;background:var(--bg);border:1px solid ${isCurrent ? 'rgba(239,68,68,0.65)' : 'var(--border)'};">
        <div style="font-size:9px;font-weight:800;color:${isCurrent ? '#f87171' : 'var(--muted)'};letter-spacing:0.3px;">${lbl}</div>
        <div style="font-size:11px;font-weight:800;margin-top:2px;color:${val === '—' ? 'var(--muted)' : 'inherit'};">${escapeHtml(val)}</div>
      </div>
    `);
  }

  return `
    <div style="display:grid;grid-template-columns:repeat(${totalCols}, 1fr);gap:6px;margin:8px 0 10px;">
      ${cols.join("")}
    </div>
  `;
}

function renderGiornata() {
  let matches = state.matches;
  if (state.favOnly) {
    matches = matches.filter(m => state.favTeams.has(m.casa) || state.favTeams.has(m.trasferta));
  }

  const outCount = state.players.filter(p => p.stato === "OUT" && !/non più a roster|svincolato/i.test(p.note_fisiche || "")).length;
  const gtdCount = state.players.filter(p => p.stato === "GTD").length;
  const teamCount = getTeams().length;

  const roundOptions = [];
  for (let r = 1; r <= TOTAL_ROUNDS; r++) {
    const girone = r <= 19 ? "Andata" : "Ritorno";
    const isCurrent = r === state.sheetRound ? " • Attuale" : "";
    roundOptions.push(`<option value="${r}" ${state.selectedRound === r ? "selected" : ""}>${r}ª Giornata (${girone})${isCurrent}</option>`);
  }

  let html = `
    <div class="summary-grid">
      <div class="stat-box"><div class="stat-val">${teamCount}</div><div class="stat-lbl">Squadre A2</div></div>
      <div class="stat-box"><div class="stat-val" style="color:var(--red)">${outCount}</div><div class="stat-lbl">Infortunati OUT</div></div>
      <div class="stat-box"><div class="stat-val" style="color:var(--yellow)">${gtdCount}</div><div class="stat-lbl">In dubbio GTD</div></div>
    </div>

    <div class="card" style="padding:10px 12px;margin-bottom:12px;">
      <label class="form-label" style="margin-bottom:6px;">📅 Seleziona giornata</label>
      <div style="display:flex;gap:8px;align-items:center;">
        <button class="icon-btn" onclick="selectRound(${state.selectedRound - 1})" ${state.selectedRound <= 1 || state.roundLoading ? "disabled" : ""} style="min-width:38px;height:38px;opacity:${state.selectedRound <= 1 ? 0.4 : 1};" title="Giornata precedente">◀</button>
        <select class="select" style="flex:1;margin:0;" onchange="selectRound(this.value)" ${state.roundLoading ? "disabled" : ""}>
          ${roundOptions.join("")}
        </select>
        <button class="icon-btn" onclick="selectRound(${state.selectedRound + 1})" ${state.selectedRound >= TOTAL_ROUNDS || state.roundLoading ? "disabled" : ""} style="min-width:38px;height:38px;opacity:${state.selectedRound >= TOTAL_ROUNDS ? 0.4 : 1};" title="Giornata successiva">▶</button>
      </div>
    </div>
  `;

  if (state.roundLoading) {
    html += `
      <div class="card empty-box">
        <div style="font-size:24px;margin-bottom:6px;">⏳</div>
        <strong>Caricamento ${state.selectedRound}ª Giornata...</strong>
        <p style="margin:4px 0 0;font-size:12px;color:var(--muted);">Recupero calendario, punteggi, parziali e roster ufficiali LNP.</p>
      </div>
    `;
    return html;
  }

  if (matches.length === 0) {
    html += `
      <div class="card empty-box">
        <div style="font-size:28px;margin-bottom:8px;">📅</div>
        <strong>Nessuna partita trovata per la ${state.selectedRound}ª Giornata</strong>
        <p style="margin:6px 0 0;">${state.favOnly ? "Nessuna delle tue squadre preferite corrisponde al filtro attivo." : "Il calendario di questa giornata non è ancora stato pubblicato dal server LNP oppure non è disponibile offline."}</p>
      </div>
    `;
    return html;
  }

  matches.forEach(m => {
    const renderQuintettoSide = (team, names) => {
      if (!names.length) return `<div class="p-sub">Quintetto in attesa</div>`;
      return names.map(n => {
        const p = matchPlayerBySurname(team, n);
        const st = p ? p.stato : "TIT";
        const role = p ? p.ruolo : "";
        const onclick = p ? `onclick="openPlayerModal('${p.id}')"` : "";
        return `
          <div class="q-player" ${onclick} style="${p ? 'cursor:pointer' : ''}">
            <span>${role ? `<strong style="color:var(--muted)">${role}</strong> ` : ""}${escapeHtml(n)}</span>
            <span class="badge b-${st}">${st}</span>
          </div>
        `;
      }).join("");
    };

    const renderOfficialRosterSide = (team, entries) => {
      if (!entries.length) return `<div class="p-sub">Tabellino non disponibile</div>`;
      return entries.map(entry => {
        const nome = typeof entry === "string" ? entry : (entry.nome || "");
        const punti = (typeof entry === "object" && entry.punti !== undefined && entry.punti !== null) ? entry.punti : null;
        const p = matchPlayerBySurname(team, nome);
        const role = p ? p.ruolo : "";
        const onclick = p ? `onclick="openPlayerModal('${p.id}')"` : "";
        return `
          <div class="q-player" ${onclick} style="${p ? 'cursor:pointer' : ''}">
            <span>${role ? `<strong style="color:var(--muted)">${role}</strong> ` : ""}${escapeHtml(nome)}</span>
            ${punti !== null ? `<span class="badge b-role" style="font-weight:800;">${escapeHtml(String(punti))} pt</span>` : ""}
          </div>
        `;
      }).join("");
    };

    const isLive = m.stato_partita === "live";
    const hasOfficialRosters = (m.roster_casa && m.roster_casa.length > 0) || (m.roster_trasferta && m.roster_trasferta.length > 0);
    const hasQuintetti = (m.quintetto_casa && m.quintetto_casa.length > 0) || (m.quintetto_trasferta && m.quintetto_trasferta.length > 0);
    const liveMeta = validateLiveMatchMeta(m);
    const liveParts = [liveMeta.label, liveMeta.clock].filter(Boolean);
    const liveSubLabel = isLive
      ? `🔴 LIVE${liveParts.length ? " • " + escapeHtml(liveParts.join(" ")) : ""}`
      : "FINALE";

    const headerRightLabel = isLive
      ? "Aggiornamento live"
      : (hasOfficialRosters ? "Roster Ufficiali" : (hasQuintetti ? "Probabili Quintetti" : (m.risultato ? "Risultato Ufficiale" : "In programma")));

    html += `
      <div class="card">
        <div class="card-header" style="margin-bottom:8px;">
          <span class="badge b-role">⏰ ${escapeHtml(m.data_ora)}</span>
          <span class="p-sub">${headerRightLabel}</span>
        </div>
        <div class="match-teams">
          <div class="m-team">
            <button class="fav-star ${state.favTeams.has(m.casa) ? 'on' : ''}" onclick="toggleFavTeam('${escapeAttr(m.casa)}', event)">★</button>
            ${escapeHtml(m.casa)}
          </div>
          ${m.risultato ? `
            <div style="text-align:center;min-width:86px;">
              <div style="font-size:16px;font-weight:900;color:${isLive ? '#f87171' : 'var(--accent)'};letter-spacing:0.5px;">${escapeHtml(m.risultato)}</div>
              <div style="font-size:9px;font-weight:800;text-transform:uppercase;color:${isLive ? '#ef4444' : 'var(--muted)'};margin-top:2px;">${liveSubLabel}</div>
            </div>
          ` : `<div class="m-vs">VS</div>`}
          <div class="m-team right">
            ${escapeHtml(m.trasferta)}
            <button class="fav-star ${state.favTeams.has(m.trasferta) ? 'on' : ''}" onclick="toggleFavTeam('${escapeAttr(m.trasferta)}', event)">★</button>
          </div>
        </div>
        ${renderQuartersBar(m)}
        ${hasOfficialRosters ? `
          <div class="quintetto-grid">
            <div class="q-col">
              <h4>${escapeHtml(m.casa)}</h4>
              ${renderOfficialRosterSide(m.casa, m.roster_casa)}
            </div>
            <div class="q-col">
              <h4>${escapeHtml(m.trasferta)}</h4>
              ${renderOfficialRosterSide(m.trasferta, m.roster_trasferta)}
            </div>
          </div>
        ` : (hasQuintetti ? `
          <div class="quintetto-grid">
            <div class="q-col">
              <h4>${escapeHtml(m.casa)}</h4>
              ${renderQuintettoSide(m.casa, m.quintetto_casa)}
            </div>
            <div class="q-col">
              <h4>${escapeHtml(m.trasferta)}</h4>
              ${renderQuintettoSide(m.trasferta, m.quintetto_trasferta)}
            </div>
          </div>
        ` : "")}
      </div>
    `;
  });

  return html;
}

function onRosterSearch(val) {
  state.searchQuery = val;
  const box = document.getElementById("rosterListContainer");
  if (box) box.innerHTML = renderRosterList();
}

function renderRosterList() {
  let filtered = state.players;
  if (state.selectedTeam !== "Tutte") filtered = filtered.filter(p => p.squadra === state.selectedTeam);
  if (state.favOnly) filtered = filtered.filter(isFavPlayer);
  if (state.searchQuery.trim()) {
    const q = state.searchQuery.trim().toLowerCase();
    filtered = filtered.filter(p => p.nome.toLowerCase().includes(q) || p.squadra.toLowerCase().includes(q));
  }

  const byTeam = {};
  filtered.forEach(p => {
    if (!byTeam[p.squadra]) byTeam[p.squadra] = [];
    byTeam[p.squadra].push(p);
  });

  const teamNames = Object.keys(byTeam).sort();
  if (teamNames.length === 0) {
    return `<div class="card empty-box">Nessun giocatore trovato.</div>`;
  }

  return teamNames.map(t => {
    const roster = byTeam[t];
    return `
      <div class="card">
        <div class="card-header">
          <div class="card-title">${escapeHtml(t)} <span class="p-sub">(${roster.length})</span></div>
          <button class="fav-star ${state.favTeams.has(t) ? 'on' : ''}" onclick="toggleFavTeam('${escapeAttr(t)}', event)" title="Squadra preferita">★</button>
        </div>
        ${roster.map(p => renderPlayerRow(p, false)).join("")}
      </div>
    `;
  }).join("");
}

function renderRoster() {
  const teams = getTeams();
  let html = `
    <div class="seg">
      <button class="${state.rosterSub === 'infermeria' ? 'active' : ''}" onclick="state.rosterSub='infermeria';render()">🏥 Infermeria (OUT / GTD)</button>
      <button class="${state.rosterSub === 'squadre' ? 'active' : ''}" onclick="state.rosterSub='squadre';render()">📋 Roster Ufficiali</button>
    </div>
  `;

  if (state.rosterSub === "infermeria") {
    const isInjured = p => (p.stato === "OUT" || p.stato === "GTD") &&
      !/non più a roster|svincolato/i.test(p.note_fisiche || "");
    const injuredAll = state.players.filter(isInjured);
    let list = injuredAll;
    if (state.injuryFilter !== "ALL") list = list.filter(p => p.stato === state.injuryFilter);
    if (state.favOnly) list = list.filter(isFavPlayer);

    html += `
      <div class="chips">
        <button class="chip ${state.injuryFilter === 'ALL' ? 'active' : ''}" onclick="state.injuryFilter='ALL';render()">Tutti (${injuredAll.length})</button>
        <button class="chip ${state.injuryFilter === 'OUT' ? 'active' : ''}" onclick="state.injuryFilter='OUT';render()">🔴 Solo OUT (${injuredAll.filter(p => p.stato === 'OUT').length})</button>
        <button class="chip ${state.injuryFilter === 'GTD' ? 'active' : ''}" onclick="state.injuryFilter='GTD';render()">🟡 Solo GTD (${injuredAll.filter(p => p.stato === 'GTD').length})</button>
      </div>
      <div class="card">
    `;

    if (list.length === 0) {
      html += `<div class="empty-box">Nessun giocatore segnalato in infermeria con i filtri attuali.</div>`;
    } else {
      html += list.map(p => renderPlayerRow(p, true)).join("");
    }
    html += `</div>`;
    return html;
  }

  // Roster ufficiali per squadra
  html += `
    <input class="input" style="margin-bottom:10px;" placeholder="Cerca giocatore o allenatore..." value="${escapeHtml(state.searchQuery)}" oninput="onRosterSearch(this.value)" />
    <div class="chips">
      <button class="chip ${state.selectedTeam === 'Tutte' ? 'active' : ''}" onclick="state.selectedTeam='Tutte';render()">Tutte (${teams.length})</button>
      ${teams.map(t => `
        <button class="chip ${state.selectedTeam === t ? 'active' : ''}" onclick="state.selectedTeam='${escapeAttr(t)}';render()">
          ${state.favTeams.has(t) ? '★ ' : ''}${escapeHtml(t)}
        </button>
      `).join("")}
    </div>
    <div id="rosterListContainer">
      ${renderRosterList()}
    </div>
  `;

  return html;
}

function renderConsigliere() {
  const { picked, capId, bestCoach, hasStats, strat } = computeIdealLineup();
  const avail = state.players.filter(p => p.ruolo !== "COACH" && p.stato !== "OUT");
  const guards = picked.filter(p => p.ruolo === "G");
  const forwards = picked.filter(p => p.ruolo === "A");
  const centers = picked.filter(p => p.ruolo === "C");

  const uniqueTeams = new Set(picked.map(p => p.squadra)).size;

  const renderSlot = (p) => {
    const isCap = p.id === capId;
    const isTop = p.tier === "TOP";
    const isBet = p.tier === "SCOMMESSA";
    const tierBadge = isTop
      ? `<span class="tier-tag tier-top">🔥 TOP</span>`
      : (isBet
        ? `<span class="tier-tag tier-bet">💎 SCOMMESSA</span>`
        : `<span class="tier-tag" style="background:rgba(56,189,248,0.16);color:#7dd3fc;border:1px solid rgba(56,189,248,0.35);">⚖️ MEDIA</span>`);

    const fptParts = [];
    if (p.media_fpt !== null) fptParts.push(`M: ${formatFpt(p.media_fpt)}`);
    if (p.ultime_3 !== null) fptParts.push(`U3: ${formatFpt(p.ultime_3)}`);
    const statLabel = fptParts.length ? fptParts.join(" • ") : `${p.prob_gioco}% impiego`;

    const reasonsHtml = (p.reasons && p.reasons.length)
      ? `<div style="display:flex;flex-wrap:wrap;justify-content:center;gap:3px;margin-top:4px;">
          ${p.reasons.map(r => `<span style="font-size:9px;font-weight:700;padding:1px 5px;border-radius:6px;background:rgba(255,255,255,0.07);color:var(--muted);">${escapeHtml(r)}</span>`).join("")}
         </div>`
      : "";

    return `
      <div class="court-slot ${isCap ? 'cap' : ''}" onclick="openPlayerModal('${p.id}')">
        ${isCap ? `<div class="cap-tag">CAP x2</div>` : ""}
        <div style="font-size:11px;color:var(--muted);font-weight:700;">${p.ruolo} • ${escapeHtml(p.squadra)}</div>
        <div style="font-size:13px;font-weight:800;margin:2px 0;">${escapeHtml(p.nome)}</div>
        <div style="font-size:10px;color:var(--accent);font-weight:800;">${statLabel}</div>
        <div style="margin-top:3px;">${tierBadge}</div>
        ${reasonsHtml}
        ${p.locked ? `<div style="font-size:10px;color:var(--blue);margin-top:3px;">🔒 Nel tuo roster</div>` : ""}
      </div>
    `;
  };

  const lockedPlayers = state.lockedIds.map(id => state.players.find(p => p.id === id)).filter(Boolean);

  return `
    <div class="card">
      <div class="card-title" style="margin-bottom:4px;">⭐ Quintetto Ideale Intelligente</div>
      <p style="margin:0 0 12px;font-size:12px;color:var(--muted);">
        Stima automaticamente le fasce (<strong>Top</strong>, <strong>Media</strong>, <strong>Scommessa</strong>) dai FPT reali, incrocia <strong>fattore campo</strong>, <strong>probabili quintetti</strong> e <strong>infortuni in squadra</strong>.
      </p>

      <label class="form-label">Strategia</label>
      <div class="chips" style="margin-bottom:6px;">
        ${Object.values(IDEAL_STRATEGIES).map(s => `
          <button class="chip ${state.idealStrategy === s.id ? 'active' : ''}" onclick="setIdealStrategy('${s.id}')">${s.label}</button>
        `).join("")}
      </div>
      <div style="font-size:11px;color:var(--muted);margin-bottom:12px;">${escapeHtml(strat.desc)}</div>

      <label class="form-label">Scegli il modulo</label>
      <div class="chips" style="margin-bottom:8px;">
        ${Object.keys(MODULES).map(mod => `
          <button class="chip ${state.module === mod ? 'active' : ''}" onclick="setModule('${mod}')">${mod}</button>
        `).join("")}
      </div>

      <label style="display:flex;align-items:center;gap:8px;font-size:13px;font-weight:700;margin:8px 0 12px;cursor:pointer;">
        <input type="checkbox" ${state.includeCoach ? "checked" : ""} onchange="setIncludeCoach(this.checked)" />
        Includi anche l'Allenatore consigliato
      </label>

      <label class="form-label">Blocca giocatori già presenti nel tuo roster (opzionale)</label>
      <select class="select" onchange="addLockedPlayer(this.value); this.value='';">
        <option value="">+ Aggiungi un giocatore da mantenere...</option>
        ${avail.sort((a,b) => a.nome.localeCompare(b.nome)).map(p => `
          <option value="${p.id}">${escapeHtml(p.nome)} (${p.ruolo} - ${escapeHtml(p.squadra)})</option>
        `).join("")}
      </select>

      <div style="margin-top:6px;">
        ${lockedPlayers.map(p => `
          <span class="locked-chip">
            🔒 ${escapeHtml(p.nome)} (${p.ruolo})
            <button onclick="removeLockedPlayer('${p.id}')">✕</button>
          </span>
        `).join("")}
      </div>
    </div>

    <div class="card">
      <div class="card-header">
        <div>
          <div class="card-title">Campo Ideale (${state.module})</div>
          <div class="p-sub">${escapeHtml(strat.mixLabel)} • ${uniqueTeams} squadre</div>
        </div>
        <button class="icon-btn" onclick="regenerateIdeal()" style="height:32px;font-size:12px;">↻ Nuova proposta</button>
      </div>

      ${!hasStats ? `
        <div style="background:rgba(56,189,248,0.12);border:1px solid rgba(56,189,248,0.35);border-radius:10px;padding:8px 10px;font-size:11px;color:#bae6fd;margin-bottom:10px;">
          💡 Medie FPT non ancora presenti: l'algoritmo usa comunque fattore campo, probabili quintetti e disponibilità.
        </div>
      ` : ""}

      <div class="court">
        <div class="court-row">${centers.map(renderSlot).join("")}</div>
        <div class="court-row">${forwards.map(renderSlot).join("")}</div>
        <div class="court-row">${guards.map(renderSlot).join("")}</div>
      </div>

      ${bestCoach ? `
        <div onclick="openPlayerModal('${bestCoach.id}')" style="cursor:pointer;margin-top:12px;padding:10px;border-radius:10px;background:var(--bg);border:1px solid var(--border);display:flex;justify-content:space-between;align-items:center;">
          <div>
            <span class="badge b-COACH">COACH</span>
            <strong style="margin-left:6px;font-size:14px;">${escapeHtml(bestCoach.nome)}</strong>
            <div class="p-sub">${escapeHtml(bestCoach.squadra)}${bestCoach.isHome ? ' • 🏠 In casa' : ''}</div>
          </div>
          <div style="display:flex;align-items:center;gap:6px;">
            <span class="p-prob">${bestCoach.prob_gioco}%</span>
            <span class="badge b-${bestCoach.stato}">${bestCoach.stato}</span>
          </div>
        </div>
      ` : ""}
    </div>
  `;
}

function renderStats() {
  let html = `
    <div class="seg">
      <button class="${state.statsSub === 'giocatori' ? 'active' : ''}" onclick="state.statsSub='giocatori';render()">🏀 Giocatori</button>
      <button class="${state.statsSub === 'coach' ? 'active' : ''}" onclick="state.statsSub='coach';render()">👔 Allenatori</button>
      <button class="${state.statsSub === 'news' ? 'active' : ''}" onclick="state.statsSub='news';render()">📰 News (${state.news.length})</button>
    </div>
  `;

  if (state.statsSub === "news") {
    const cats = ["Tutte", "Generale", "Infortunio", "Mercato"];
    let list = state.news;
    if (state.newsCat !== "Tutte") list = list.filter(n => n.categoria === state.newsCat);
    if (state.favOnly) list = list.filter(n => state.favTeams.has(n.squadra));

    html += `
      <div class="chips">
        ${cats.map(c => `<button class="chip ${state.newsCat === c ? 'active' : ''}" onclick="state.newsCat='${c}';render()">${c}</button>`).join("")}
      </div>
    `;

    if (list.length === 0) {
      html += `<div class="card empty-box">Nessuna notizia disponibile al momento.</div>`;
    } else {
      html += list.map(n => `
        <div class="card">
          <div class="card-header" style="margin-bottom:6px;">
            <span class="badge ${n.categoria === 'Infortunio' ? 'b-OUT' : (n.categoria === 'Mercato' ? 'b-COACH' : 'b-role')}">${escapeHtml(n.categoria)}</span>
            <span class="p-sub">${escapeHtml(n.squadra)} • ${escapeHtml(n.data)}</span>
          </div>
          <div style="font-size:14px;font-weight:800;margin-bottom:4px;">${escapeHtml(n.titolo)}</div>
          <div style="font-size:13px;color:var(--muted);line-height:1.45;">${escapeHtml(n.testo)}</div>
        </div>
      `).join("");
    }
    return html;
  }

  const isCoach = state.statsSub === "coach";
  const teams = getTeams();
  let list = state.players.filter(p => isCoach ? p.ruolo === "COACH" : p.ruolo !== "COACH");
  if (state.favOnly) list = list.filter(isFavPlayer);
  if (state.statsTeam !== "Tutte") list = list.filter(p => p.squadra === state.statsTeam);
  if (!isCoach && state.statsRole !== "Tutti") list = list.filter(p => p.ruolo === state.statsRole);

  list = [...list].sort((a, b) => {
    if (isCoach) return a.nome.localeCompare(b.nome);
    if (state.statsSort === "fpt") {
      const av = (a.media_fpt !== null && Number.isFinite(a.media_fpt)) ? a.media_fpt : -Infinity;
      const bv = (b.media_fpt !== null && Number.isFinite(b.media_fpt)) ? b.media_fpt : -Infinity;
      if (bv !== av) return bv - av;
      return a.nome.localeCompare(b.nome);
    }
    if (state.statsSort === "prob") return b.prob_gioco - a.prob_gioco;
    return a.nome.localeCompare(b.nome);
  });

  html += `
    <div style="display:grid;grid-template-columns:${isCoach ? '1fr' : '1fr 1fr'};gap:8px;margin-bottom:10px;">
      <select class="select" onchange="state.statsTeam=this.value;render()">
        <option value="Tutte" ${state.statsTeam === 'Tutte' ? 'selected' : ''}>Squadra: Tutte</option>
        ${teams.map(t => `<option value="${escapeAttr(t)}" ${state.statsTeam === t ? 'selected' : ''}>${escapeHtml(t)}</option>`).join("")}
      </select>
      ${!isCoach ? `
        <select class="select" onchange="state.statsRole=this.value;render()">
          <option value="Tutti" ${state.statsRole === 'Tutti' ? 'selected' : ''}>Ruolo: Tutti</option>
          <option value="G" ${state.statsRole === 'G' ? 'selected' : ''}>Guardie (G)</option>
          <option value="A" ${state.statsRole === 'A' ? 'selected' : ''}>Ali (A)</option>
          <option value="C" ${state.statsRole === 'C' ? 'selected' : ''}>Centri (C)</option>
        </select>
      ` : ""}
    </div>
    ${!isCoach ? `
      <div class="chips">
        <button class="chip ${state.statsSort === 'fpt' ? 'active' : ''}" onclick="state.statsSort='fpt';render()">FTP</button>
        <button class="chip ${state.statsSort === 'prob' ? 'active' : ''}" onclick="state.statsSort='prob';render()">% Impiego</button>
        <button class="chip ${state.statsSort === 'nome' ? 'active' : ''}" onclick="state.statsSort='nome';render()">A - Z</button>
      </div>
    ` : ""}
    <div class="card">
      ${list.length ? list.map(p => renderPlayerRow(p, false)).join("") : '<div class="empty-box">Nessun dato trovato.</div>'}
    </div>
  `;
  return html;
}

function renderPlayerRow(p, showNotes) {
  const isCoach = p.ruolo === "COACH";
  const hasFpt = !isCoach && p.media_fpt !== null && Number.isFinite(p.media_fpt);
  const fptTxt = hasFpt ? formatFpt(p.media_fpt, true) : "—";
  const fptColor = hasFpt && p.media_fpt < 0 ? "color:var(--red);" : "";
  const subRight = p.crediti !== null
    ? `${p.crediti} CR • ${p.prob_gioco}%`
    : `${p.prob_gioco}% impiego`;
  return `
    <div class="player-row" onclick="openPlayerModal('${p.id}')">
      <div class="player-main">
        <button class="fav-star ${state.favPlayers.has(p.id) ? 'on' : ''}" onclick="toggleFavPlayer('${p.id}', event)">★</button>
        <div style="min-width:0;">
          <div class="p-name">${escapeHtml(p.nome)}</div>
          <div class="p-sub">
            <span class="badge ${isCoach ? 'b-COACH' : 'b-role'}" style="padding:1px 5px;font-size:10px;">${p.ruolo}</span>
            ${escapeHtml(p.squadra)}
            ${showNotes && p.note_fisiche ? ` • <span style="color:#fca5a5">${escapeHtml(p.note_fisiche)}</span>` : ""}
          </div>
        </div>
      </div>
      <div class="p-right">
        <div>
          ${!isCoach ? `<div class="p-fpt" style="${fptColor}">${fptTxt}</div>` : ""}
          <div class="p-prob">${subRight}</div>
        </div>
        <span class="badge b-${p.stato}">${p.stato}</span>
      </div>
    </div>
  `;
}

// Azioni Consigliere
function setIdealStrategy(stratId) {
  if (!IDEAL_STRATEGIES[stratId]) return;
  state.idealStrategy = stratId;
  localStorage.setItem("flnp_strategy", stratId);
  render();
}
function setModule(mod) {
  state.module = mod;
  localStorage.setItem("flnp_module", mod);
  render();
}
function setIncludeCoach(val) {
  state.includeCoach = val;
  localStorage.setItem("flnp_coach", String(val));
  render();
}
function addLockedPlayer(id) {
  if (!id || state.lockedIds.includes(id)) return;
  if (state.lockedIds.length >= 5) return;
  state.lockedIds.push(id);
  localStorage.setItem("flnp_locked", JSON.stringify(state.lockedIds));
  render();
}
function removeLockedPlayer(id) {
  state.lockedIds = state.lockedIds.filter(x => x !== id);
  localStorage.setItem("flnp_locked", JSON.stringify(state.lockedIds));
  render();
}

// Modali
function openPlayerModal(id) {
  const p = state.players.find(x => x.id === id);
  if (!p) return;
  const isCoach = p.ruolo === "COACH";
  const body = document.getElementById("playerModalBody");
  body.innerHTML = `
    <div class="modal-head">
      <div>
        <div class="card-title">${escapeHtml(p.nome)}</div>
        <div class="p-sub">${escapeHtml(p.squadra)} • Ruolo ${p.ruolo}</div>
      </div>
      <button class="close-btn" onclick="closeModal('playerModal')">✕</button>
    </div>
    ${isCoach ? `
      <div class="summary-grid" style="grid-template-columns:1fr;">
        <div class="stat-box"><div class="stat-val"><span class="badge b-${p.stato}">${p.stato}</span></div><div class="stat-lbl">${p.prob_gioco}% Impiego</div></div>
      </div>
    ` : `
      <div class="summary-grid">
        <div class="stat-box"><div class="stat-val" style="color:${p.media_fpt !== null && p.media_fpt < 0 ? 'var(--red)' : 'var(--accent)'}">${formatFpt(p.media_fpt)}</div><div class="stat-lbl">Media FPT</div></div>
        <div class="stat-box"><div class="stat-val" style="color:${p.ultime_3 !== null && p.ultime_3 < 0 ? 'var(--red)' : 'var(--blue)'}">${formatFpt(p.ultime_3)}</div><div class="stat-lbl">U3 (Ultime 3)</div></div>
        <div class="stat-box"><div class="stat-val"><span class="badge b-${p.stato}">${p.stato}</span></div><div class="stat-lbl">${p.prob_gioco}% Impiego</div></div>
      </div>
    `}
    ${p.crediti !== null ? `
      <div style="display:flex;justify-content:space-between;align-items:center;background:var(--bg);border:1px solid var(--border);border-radius:10px;padding:8px 12px;margin-bottom:10px;font-size:13px;">
        <span style="color:var(--muted);font-weight:700;">Costo FantaLNP</span>
        <strong style="color:#facc15;">${p.crediti} Crediti</strong>
      </div>
    ` : ""}
    <div class="card" style="background:var(--bg);margin-bottom:10px;">
      <div style="font-size:12px;font-weight:700;color:var(--muted);margin-bottom:4px;">Note fisiche / Infermeria</div>
      <div style="font-size:13px;">${escapeHtml(p.note_fisiche || "Nessuna segnalazione particolare.")}</div>
    </div>
    <button class="btn-primary" onclick="toggleFavPlayer('${p.id}'); openPlayerModal('${p.id}');">
      ${state.favPlayers.has(p.id) ? "★ Rimuovi dai Preferiti" : "☆ Aggiungi ai Preferiti"}
    </button>
  `;
  document.getElementById("playerModal").classList.add("open");
}

function openSettingsModal() {
  const masked = "********************************";
  ["cfgGiocatori", "cfgPartite", "cfgNotizie"].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.value = masked;
    el.readOnly = true;
    el.disabled = true;
    el.style.opacity = "0.75";
    el.style.cursor = "not-allowed";
  });
  const modal = document.getElementById("settingsModal");
  if (modal) {
    // Rende non cliccabili i due tasti in fondo mantenendoli graficamente identici
    modal.querySelectorAll("button:not(.close-btn)").forEach(btn => {
      btn.style.pointerEvents = "none";
      btn.setAttribute("tabindex", "-1");
      btn.setAttribute("aria-disabled", "true");
    });
    modal.classList.add("open");
  }
}
function saveSettings() {
  // Disabilitato: nessuna azione al clic
  return;
}
function resetSettings() {
  // Disabilitato: nessuna azione al clic
  return;
}
function openInstallModal() {
  document.getElementById("installModal").classList.add("open");
}
function closeModal(id) {
  document.getElementById(id).classList.remove("open");
}

function escapeHtml(s) {
  return String(s || "").replace(/[&<>"']/g, m => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[m]));
}
function escapeAttr(s) {
  return String(s || "").replace(/'/g, "\\'").replace(/"/g, "&quot;");
}

// Registrazione Service Worker (PWA per iOS & PWABuilder Android APK)
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => {});
  });
}

// Avvio automatico
loadAllData();
