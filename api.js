/* ================================================
   RoxyScore — api.js  v0.6
   API-Football v3 + Akıllı Cache Sistemi
   
   Cache Stratejisi (100 istek/gün bütçesi için):
   - Bugünün maçları: 15 dakika localStorage cache
   - Canlı maç varsa: 60 saniye cache (otomatik)
   - Maç detayı: localStorage'da sakla, tekrar çekme
   - İstek sayacı: günlük kullanımı takip et
   ================================================ */

const API = (() => {
  // Bellek cache (sayfa içi)
  const memCache = {};

  // ── CACHE YÖNETİMİ ───────────────────────────
  const CACHE_KEYS = {
    TODAY:    'rs_api_today',
    TODAY_TS: 'rs_api_today_ts',
    USAGE:    'rs_api_usage',
  };

  // Kaç dakika cache tutulsun (canlı maç yoksa 15dk, varsa 1dk)
  const CACHE_MINS_NORMAL = 15;
  const CACHE_MINS_LIVE   = 1;

  function lsGet(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
  }
  function lsSet(key, val) {
    try { localStorage.setItem(key, JSON.stringify(val)); } catch {}
  }

  // Günlük istek sayacı
  function trackRequest() {
    const today = new Date().toDateString();
    const usage = lsGet(CACHE_KEYS.USAGE) || { date: today, count: 0 };
    if (usage.date !== today) { usage.date = today; usage.count = 0; }
    usage.count++;
    lsSet(CACHE_KEYS.USAGE, usage);
    console.log(`📊 API isteği: ${usage.count}/100 bugün`);
  }

  function getDailyUsage() {
    const today = new Date().toDateString();
    const usage = lsGet(CACHE_KEYS.USAGE) || { date: today, count: 0 };
    return usage.date === today ? usage.count : 0;
  }

  // ── HTTP İSTEK ───────────────────────────────
  async function request(endpoint, params) {
    const url = new URL(API_BASE_URL + endpoint);
    Object.entries(params || {}).forEach(([k, v]) => url.searchParams.set(k, v));
    const key = url.toString();

    // Bellek cache kontrolü
    if (memCache[key] && Date.now() - memCache[key].ts < memCache[key].ttl) {
      return memCache[key].data;
    }

    // API key yoksa hata ver
    if (!API_KEY) {
      console.warn('API key bulunamadı! keys.js dosyasını kontrol et.');
      return null;
    }

    trackRequest();

    try {
      const resp = await fetch(url.toString(), {
        method: 'GET',
        headers: API_HEADERS,
      });

      if (resp.status === 429) {
        console.warn('API rate limit! Çok fazla istek.');
        return null;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

      const json = await resp.json();

      if (json.errors && Object.keys(json.errors).length > 0) {
        const errMsg = JSON.stringify(json.errors);
        console.warn('API hatası:', errMsg);
        // Token hatası veya limit hatası
        if (errMsg.includes('token') || errMsg.includes('limit')) return null;
        return null;
      }

      const data = json.response || [];
      memCache[key] = { data, ts: Date.now(), ttl: 60000 }; // 1dk bellek cache
      return data;

    } catch (e) {
      console.warn('API isteği başarısız:', e.message);
      return null;
    }
  }

  // ── YARDIMCILAR ──────────────────────────────
  function currentSeason() {
    const now = new Date();
    return now.getMonth() >= 7 ? now.getFullYear() : now.getFullYear() - 1;
  }

  function todayStr() {
    return new Date().toISOString().split('T')[0];
  }

  // ── BUGÜNÜN MAÇLARI (ANA FONKSİYON) ─────────
  // localStorage cache ile 100 isteği verimli kullan
  async function getTodayFixtures(forceRefresh) {
    const today = todayStr();
    const cachedTs  = lsGet(CACHE_KEYS.TODAY_TS);
    const cachedDay = cachedTs && cachedTs.date;
    const cachedAt  = cachedTs && cachedTs.ts;

    // Cache geçerli mi?
    if (!forceRefresh && cachedDay === today && cachedAt) {
      const cached = lsGet(CACHE_KEYS.TODAY);
      if (cached) {
        // Canlı maç varsa 1dk, yoksa 15dk cache
        const hasLive = cached.some(f => {
          const s = f.fixture && f.fixture.status && f.fixture.status.short;
          return ['1H','HT','2H','ET','BT','P','LIVE'].includes(s);
        });
        const maxAge = (hasLive ? CACHE_MINS_LIVE : CACHE_MINS_NORMAL) * 60 * 1000;
        if (Date.now() - cachedAt < maxAge) {
          console.log(`Cache'den yüklendi (${Math.round((Date.now()-cachedAt)/1000)}sn önce)`);
          return cached;
        }
      }
    }

    // API'den çek
    console.log('API\'den maçlar çekiliyor...');
    const promises = LEAGUE_CONFIG.map(lc =>
      request('/fixtures', {
        league:   lc.id,
        season:   currentSeason(),
        date:     today,
        timezone: 'Europe/Istanbul',
      })
    );

    const results = await Promise.allSettled(promises);
    const fixtures = [];
    results.forEach(r => {
      if (r.status === 'fulfilled' && Array.isArray(r.value)) {
        fixtures.push(...r.value);
      }
    });

    // Cache'e kaydet
    if (fixtures.length > 0) {
      lsSet(CACHE_KEYS.TODAY, fixtures);
      lsSet(CACHE_KEYS.TODAY_TS, { date: today, ts: Date.now() });
    }

    return fixtures;
  }

  // ── TAKIM FİKSTÜRÜ ───────────────────────────
  async function getTeamFixtures(teamId, season) {
    season = season || currentSeason();
    return await request('/fixtures', {
      team:     teamId,
      season:   season,
      timezone: 'Europe/Istanbul',
    });
  }

  // ── MAÇ İSTATİSTİKLERİ ───────────────────────
  async function getFixtureStats(fixtureId) {
    const data = await request('/fixtures/statistics', { fixture: fixtureId });
    if (!data || !data.length) return [];
    return mapStats(data);
  }

  // ── KADRO ────────────────────────────────────
  async function getFixtureLineups(fixtureId) {
    const data = await request('/fixtures/lineups', { fixture: fixtureId });
    if (!data || !data.length) return null;
    return mapLineup(data);
  }

  // ── OLAYLAR ──────────────────────────────────
  async function getFixtureEvents(fixtureId, homeTeamId) {
    const data = await request('/fixtures/events', { fixture: fixtureId });
    if (!data || !data.length) return [];
    return mapEvents(data, homeTeamId);
  }

  // ── H2H ──────────────────────────────────────
  async function getH2H(teamA, teamB) {
    const data = await request('/fixtures/headtohead', {
      h2h:  `${teamA}-${teamB}`,
      last: 10,
    });
    if (!data) return { wins: { home: 0, draw: 0, away: 0 }, matches: [] };
    return mapH2H(data, String(teamA), String(teamB));
  }

  // ── PUAN TABLOSU ─────────────────────────────
  async function getStandings(leagueId) {
    return await request('/standings', {
      league: leagueId,
      season: currentSeason(),
    });
  }

  // ── MAPPERS ──────────────────────────────────
  function mapEvents(apiEvents, homeTeamId) {
    return apiEvents.map(e => ({
      min:    e.time.elapsed,
      type:   e.type === 'Goal' ? 'goal'
            : e.type === 'Card' ? (e.detail === 'Red Card' ? 'red' : 'yellow')
            : e.type === 'subst' ? 'sub'
            : e.type.toLowerCase(),
      side:   String(e.team.id) === String(homeTeamId) ? 'home' : 'away',
      player: (e.player && e.player.name) || '?',
      assist: (e.assist && e.assist.name) || '',
      detail: e.detail || '',
    }));
  }

  function mapStats(apiStats) {
    if (!apiStats || apiStats.length < 2) return [];
    const home = apiStats[0].statistics || [];
    const away = apiStats[1].statistics || [];
    const LABELS = {
      'Ball Possession':  { label: 'Topa Sahip Olma', type: 'possession' },
      'Total Shots':      { label: 'Şut' },
      'Shots on Goal':    { label: 'İsabetli Şut' },
      'Shots off Goal':   { label: 'İsabetsiz Şut' },
      'Corner Kicks':     { label: 'Korner' },
      'Fouls':            { label: 'Faul' },
      'Offsides':         { label: 'Ofsayt' },
      'Yellow Cards':     { label: 'Sarı Kart' },
      'Red Cards':        { label: 'Kırmızı Kart' },
      'Goalkeeper Saves': { label: 'Kurtarış' },
      'Total passes':     { label: 'Pas' },
    };
    const result = [];
    home.forEach(stat => {
      const meta = LABELS[stat.type];
      if (!meta) return;
      const awayStat = away.find(s => s.type === stat.type);
      let hv = stat.value || 0;
      let av = awayStat ? (awayStat.value || 0) : 0;
      if (typeof hv === 'string') hv = parseInt(hv) || 0;
      if (typeof av === 'string') av = parseInt(av) || 0;
      result.push({ label: meta.label, home: hv, away: av, type: meta.type });
    });
    return result;
  }

  function mapLineup(apiLineups) {
    if (!apiLineups || apiLineups.length < 2) return null;
    function mapPlayers(list) {
      return (list || []).map(p => ({
        num:  (p.player && p.player.number) || '',
        name: (p.player && p.player.name)   || '',
        pos:  (p.player && p.player.pos)    || '',
      }));
    }
    return {
      home: {
        formation: apiLineups[0].formation || '',
        starting:  mapPlayers(apiLineups[0].startXI || []),
        subs:      mapPlayers(apiLineups[0].substitutes || []),
        coach:     (apiLineups[0].coach && apiLineups[0].coach.name) || '',
      },
      away: {
        formation: apiLineups[1].formation || '',
        starting:  mapPlayers(apiLineups[1].startXI || []),
        subs:      mapPlayers(apiLineups[1].substitutes || []),
        coach:     (apiLineups[1].coach && apiLineups[1].coach.name) || '',
      },
    };
  }

  function mapH2H(apiFixtures, homeTeamId, awayTeamId) {
    let hw = 0, d = 0, aw = 0;
    const matches = apiFixtures.slice(0, 10).map(f => {
      const hGoals = (f.goals && f.goals.home != null) ? f.goals.home : 0;
      const aGoals = (f.goals && f.goals.away != null) ? f.goals.away : 0;
      const isHomeFirst = String(f.teams.home.id) === String(homeTeamId);
      const oh = isHomeFirst ? hGoals : aGoals;
      const oa = isHomeFirst ? aGoals : hGoals;
      if (oh > oa) hw++; else if (oh < oa) aw++; else d++;
      const dt = new Date(f.fixture.date);
      return {
        date:      dt.toLocaleDateString('tr-TR', { day:'numeric', month:'short', year:'numeric' }),
        homeScore: oh,
        awayScore: oa,
      };
    });
    return { wins: { home: hw, draw: d, away: aw }, matches };
  }

  function mapTeamFixture(f, teamId) {
    const fix   = f.fixture;
    const teams = f.teams;
    const goals = f.goals;
    const lg    = f.league;
    const lc    = (typeof LEAGUE_MAP !== 'undefined' && LEAGUE_MAP[parseInt(lg.id)]) || { name: lg.name, flag: '🏆' };
    const isHome = String(teams.home.id) === String(teamId);
    const shortSt = fix.status.short;
    const liveStatuses = ['1H','HT','2H','ET','BT','P','LIVE'];
    const doneStatuses = ['FT','AET','PEN'];
    let status = 'upcoming';
    if (liveStatuses.includes(shortSt)) status = 'live';
    else if (doneStatuses.includes(shortSt)) status = 'finished';
    const myGoals  = isHome ? goals.home : goals.away;
    const oppGoals = isHome ? goals.away : goals.home;
    const opp      = isHome ? teams.away : teams.home;
    const kt       = new Date(fix.date);
    return {
      id:         String(fix.id),
      fixtureId:  fix.id,
      isHome,
      oppId:      String(opp.id),
      oppName:    opp.name,
      oppLogo:    opp.logo || '',
      myGoals:    myGoals != null ? myGoals : null,
      oppGoals:   oppGoals != null ? oppGoals : null,
      status,
      minute:     fix.status.elapsed,
      leagueName: lc.name || lg.name,
      leagueFlag: lc.flag || '🏆',
      date:       kt.toLocaleDateString('tr-TR', { day:'numeric', month:'short', year:'numeric' }),
      time:       kt.toLocaleTimeString('tr-TR', { hour:'2-digit', minute:'2-digit' }),
      matchweek:  lg.round || '',
    };
  }

  // Renk yardımcıları
  function getTeamColor(teamId) {
    const tc = typeof TEAM_COLORS !== 'undefined' && TEAM_COLORS[parseInt(teamId)];
    if (tc) return tc.color;
    const tp = typeof TEAM_PROFILES !== 'undefined' && TEAM_PROFILES[String(teamId)];
    return tp ? tp.color : '#1e2740';
  }
  function getTeamColor2(teamId) {
    const tc = typeof TEAM_COLORS !== 'undefined' && TEAM_COLORS[parseInt(teamId)];
    if (tc) return tc.color2;
    const tp = typeof TEAM_PROFILES !== 'undefined' && TEAM_PROFILES[String(teamId)];
    return tp ? (tp.color2 || 'rgba(255,255,255,0.15)') : 'rgba(255,255,255,0.15)';
  }
  function getTeamShort(teamId, name) {
    const tc = typeof TEAM_COLORS !== 'undefined' && TEAM_COLORS[parseInt(teamId)];
    if (tc) return tc.short;
    const tp = typeof TEAM_PROFILES !== 'undefined' && TEAM_PROFILES[String(teamId)];
    if (tp) return tp.short;
    return (name || 'UNK').replace(/\s+/g, '').substring(0, 3).toUpperCase();
  }

  return {
    getTodayFixtures,
    getTeamFixtures,
    getFixtureStats,
    getFixtureLineups,
    getFixtureEvents,
    getH2H,
    getStandings,
    mapTeamFixture,
    mapEvents,
    mapStats,
    mapLineup,
    mapH2H,
    getTeamColor,
    getTeamColor2,
    getTeamShort,
    getDailyUsage,
    currentSeason,
  };
})();
