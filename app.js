(() => {
  'use strict';

  /* ========================================================================
     Constants & Configuration
     ======================================================================== */
  const STORAGE_KEY = 'hand_and_foot_scorekeeper_v1';
  const IDB_NAME = 'HandAndFootScorekeeperDB';
  const IDB_STORE = 'state';
  const IDB_KEY = 'current';
  const TOTAL_ROUNDS = 4;
  const WENT_OUT_BONUS = 100;
  const DEAL_BONUS = 100;
  const BOOK_VALUES = { red: 500, black: 300, wild: 1000 };
  const PLAYER_COUNTS = [2, 4, 6, 8];
  const ROUND_MELDS = { 1: 50, 2: 90, 3: 120, 4: 150 };

  /* ========================================================================
     Dual-Layer Persistence (localStorage + IndexedDB + Storage Persist API)
     Ensures scores and half-typed inputs survive hours of phone sleep or
     mobile browser tab eviction.
     ======================================================================== */
  const Persistence = {
    dbPromise: null,

    openDB() {
      if (this.dbPromise) return this.dbPromise;
      if (!('indexedDB' in window)) return Promise.resolve(null);
      this.dbPromise = new Promise((resolve) => {
        try {
          const req = indexedDB.open(IDB_NAME, 1);
          req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(IDB_STORE)) {
              db.createObjectStore(IDB_STORE);
            }
          };
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
      return this.dbPromise;
    },

    requestPersistentStorage() {
      if (navigator.storage && typeof navigator.storage.persist === 'function') {
        navigator.storage.persist().catch(() => {});
      }
    },

    saveSync(stateObj) {
      const payload = JSON.stringify(stateObj);
      try {
        localStorage.setItem(STORAGE_KEY, payload);
      } catch {
        // Ignore quota errors; IndexedDB mirror still attempts write.
      }
      this.saveIDB(payload);
    },

    async saveIDB(payload) {
      const db = await this.openDB();
      if (!db) return;
      try {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(payload, IDB_KEY);
      } catch {
        // Ignore IDB errors in private browsing modes.
      }
    },

    loadSync() {
      try {
        const raw = localStorage.getItem(STORAGE_KEY);
        if (raw) return JSON.parse(raw);
      } catch {
        // Fall through to IDB recovery.
      }
      return null;
    },

    async loadIDB() {
      const db = await this.openDB();
      if (!db) return null;
      return new Promise((resolve) => {
        try {
          const tx = db.transaction(IDB_STORE, 'readonly');
          const req = tx.objectStore(IDB_STORE).get(IDB_KEY);
          req.onsuccess = () => {
            try {
              resolve(req.result ? JSON.parse(req.result) : null);
            } catch {
              resolve(null);
            }
          };
          req.onerror = () => resolve(null);
        } catch {
          resolve(null);
        }
      });
    }
  };

  /* ========================================================================
     Application State
     ======================================================================== */
  function createDefaultState() {
    return {
      version: 1,
      view: 'home', // 'home' | 'new_players' | 'new_names' | 'resume_setup' | 'round_entry' | 'round_scoreboard' | 'final_scores'
      lastSavedAt: null,
      setupDraft: createSetupDraft(),
      game: null
    };
  }

  function createSetupDraft(playerCount = 4, startRound = 1) {
    const validCount = PLAYER_COUNTS.includes(playerCount) ? playerCount : 4;
    const draft = {
      playerCount: validCount,
      startRound,
      teams: []
    };
    draft.teams = buildTeamsForConfig(validCount, []);
    return draft;
  }

  function isPairedCount(playerCount) {
    return playerCount > 2;
  }

  function buildTeamsForConfig(playerCount, existingTeams = []) {
    const useTeams = isPairedCount(playerCount);
    const teamCount = useTeams ? playerCount / 2 : playerCount;
    const playersPerTeam = useTeams ? 2 : 1;
    const teams = [];

    for (let t = 0; t < teamCount; t++) {
      const prevTeam = existingTeams[t];
      const teamId = `team-${t + 1}`;
      const players = [];
      for (let p = 0; p < playersPerTeam; p++) {
        const globalIdx = t * playersPerTeam + p + 1;
        const prevPlayer = prevTeam && prevTeam.players ? prevTeam.players[p] : null;
        players.push({
          id: `player-${t + 1}-${p + 1}`,
          name: prevPlayer ? prevPlayer.name : '',
          placeholder: `Player ${globalIdx}`
        });
      }
      teams.push({
        id: teamId,
        name: prevTeam ? prevTeam.name : '',
        placeholder: useTeams ? `Team ${t + 1}` : `Player ${t + 1}`,
        startingScore: prevTeam && prevTeam.startingScore !== undefined ? prevTeam.startingScore : '0',
        players
      });
    }
    return teams;
  }

  function createEmptyBookCounts() {
    return { red: 0, black: 0, wild: 0 };
  }

  function computeSimpleBookPoints(counts) {
    if (!counts) return 0;
    return (
      (counts.red || 0) * BOOK_VALUES.red +
      (counts.black || 0) * BOOK_VALUES.black +
      (counts.wild || 0) * BOOK_VALUES.wild
    );
  }

  function ensureBookCounts(game) {
    if (!game.draftRound.bookCounts || typeof game.draftRound.bookCounts !== 'object') {
      game.draftRound.bookCounts = {};
    }
    game.teams.forEach((team) => {
      const existing = game.draftRound.bookCounts[team.id];
      if (!existing || typeof existing !== 'object') {
        game.draftRound.bookCounts[team.id] = createEmptyBookCounts();
      } else {
        existing.red = Number.isFinite(existing.red) ? existing.red : 0;
        existing.black = Number.isFinite(existing.black) ? existing.black : 0;
        existing.wild = Number.isFinite(existing.wild) ? existing.wild : 0;
      }
    });
  }

  function createEmptyRoundDraft(teams) {
    const bookPoints = {};
    const bookCounts = {};
    const playerPoints = {};
    teams.forEach((team) => {
      bookPoints[team.id] = '';
      bookCounts[team.id] = createEmptyBookCounts();
      team.players.forEach((player) => {
        playerPoints[player.id] = '';
      });
    });
    return {
      wentOutTeamId: null,
      dealBonusPlayerIds: [],
      bookPoints,
      bookCounts,
      playerPoints
    };
  }

  let state = createDefaultState();
  let savePulseTimer = null;
  let toastTimer = null;
  let modalCallback = null;

  /* ========================================================================
     State Helpers & Persistence Triggers
     ======================================================================== */
  function persistState() {
    state.lastSavedAt = Date.now();
    Persistence.saveSync(state);
    updateSaveIndicator(true);
  }

  function updateSaveIndicator(pulse = false) {
    const indicator = document.getElementById('save-indicator');
    const textEl = document.getElementById('save-indicator-text');
    if (!indicator || !textEl) return;

    if (state.lastSavedAt) {
      const timeStr = new Date(state.lastSavedAt).toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit'
      });
      textEl.textContent = `Saved ${timeStr}`;
    } else {
      textEl.textContent = 'Saved';
    }

    if (pulse) {
      indicator.classList.add('saving');
      clearTimeout(savePulseTimer);
      savePulseTimer = setTimeout(() => {
        indicator.classList.remove('saving');
      }, 450);
    }
  }

  function showToast(message) {
    const toast = document.getElementById('toast');
    if (!toast) return;
    toast.textContent = message;
    toast.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toast.hidden = true;
    }, 2800);
  }

  function openConfirmModal({ title, message, confirmLabel = 'Continue', danger = false, onConfirm }) {
    const modal = document.getElementById('confirm-modal');
    const titleEl = document.getElementById('confirm-modal-title');
    const msgEl = document.getElementById('confirm-modal-message');
    const okBtn = document.getElementById('confirm-modal-ok');

    titleEl.textContent = title;
    msgEl.textContent = message;
    okBtn.textContent = confirmLabel;
    okBtn.className = danger ? 'btn btn-danger-outline' : 'btn btn-primary';
    modalCallback = onConfirm;
    modal.hidden = false;
    okBtn.focus();
  }

  function closeConfirmModal() {
    const modal = document.getElementById('confirm-modal');
    modal.hidden = true;
    modalCallback = null;
  }

  /* ========================================================================
     Scoring & Formatting Utilities
     ======================================================================== */
  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function parseScoreString(raw) {
    if (raw === null || raw === undefined) return NaN;
    const cleaned = String(raw).trim().replace(/,/g, '');
    if (cleaned === '' || cleaned === '-' || cleaned === '+') return NaN;
    const num = Number(cleaned);
    return Number.isFinite(num) ? Math.trunc(num) : NaN;
  }

  function formatNumber(n) {
    return Number(n).toLocaleString('en-US');
  }

  function formatSigned(n) {
    const num = Number(n);
    if (num > 0) return `+${formatNumber(num)}`;
    return formatNumber(num);
  }

  function computeTeamTotal(game, teamId, upToRound = TOTAL_ROUNDS) {
    const team = game.teams.find((t) => t.id === teamId);
    if (!team) return 0;
    let total = team.startingScore || 0;
    for (let r = game.startRound; r <= upToRound; r++) {
      const roundRec = game.rounds[r];
      if (roundRec && roundRec.teamTotals && typeof roundRec.teamTotals[teamId] === 'number') {
        total += roundRec.teamTotals[teamId];
      }
    }
    return total;
  }

  function getRankedStandings(game, upToRound = TOTAL_ROUNDS) {
    const list = game.teams.map((team) => ({
      team,
      total: computeTeamTotal(game, team.id, upToRound)
    }));
    list.sort((a, b) => b.total - a.total);
    let currentRank = 1;
    list.forEach((item, idx) => {
      if (idx > 0 && item.total < list[idx - 1].total) {
        currentRank = idx + 1;
      }
      item.rank = currentRank;
    });
    return list;
  }

  function getLastCompletedRound(game) {
    if (!game || !game.rounds) return null;
    const nums = Object.keys(game.rounds)
      .map(Number)
      .filter((n) => Number.isFinite(n))
      .sort((a, b) => a - b);
    return nums.length ? nums[nums.length - 1] : null;
  }

  function hasActiveGame() {
    return Boolean(state.game && !state.game.finished);
  }

  function hasAnyStartingScores(game) {
    return game.teams.some((t) => (t.startingScore || 0) !== 0) || game.startRound > 1;
  }

  /* ========================================================================
     Navigation & Header Updates
     ======================================================================== */
  function setView(nextView, { scrollTop = true } = {}) {
    state.view = nextView;
    persistState();
    render();
    if (scrollTop) {
      window.scrollTo({ top: 0, behavior: 'instant' });
    }
  }

  function updateHeader() {
    const topBar = document.getElementById('top-bar');
    const roundLabel = document.getElementById('header-round-label');

    if (state.view === 'home') {
      topBar.hidden = true;
      return;
    }

    topBar.hidden = false;
    updateSaveIndicator(false);

    if (state.view === 'new_players' || state.view === 'new_names') {
      roundLabel.textContent = 'New Game';
    } else if (state.view === 'resume_setup') {
      roundLabel.textContent = 'Resume Game';
    } else if (state.view === 'round_entry' && state.game) {
      roundLabel.textContent = `Round ${state.game.currentRound} of ${TOTAL_ROUNDS}`;
    } else if (state.view === 'round_scoreboard' && state.game) {
      roundLabel.textContent = `After Round ${state.game.currentRound}`;
    } else if (state.view === 'final_scores') {
      roundLabel.textContent = 'Final Scores';
    } else {
      roundLabel.textContent = 'Hand & Foot';
    }
  }

  /* ========================================================================
     View Renderers
     ======================================================================== */
  function render() {
    updateHeader();
    const main = document.getElementById('app-main');
    if (!main) return;

    switch (state.view) {
      case 'home':
        main.innerHTML = renderHomeView();
        bindHomeEvents();
        break;
      case 'new_players':
        main.innerHTML = renderNewPlayersView();
        bindNewPlayersEvents();
        break;
      case 'new_names':
        main.innerHTML = renderNewNamesView();
        bindNewNamesEvents();
        break;
      case 'resume_setup':
        main.innerHTML = renderResumeSetupView();
        bindResumeSetupEvents();
        break;
      case 'round_entry':
        if (!state.game) return setView('home');
        main.innerHTML = renderRoundEntryView();
        bindRoundEntryEvents();
        break;
      case 'round_scoreboard':
        if (!state.game) return setView('home');
        main.innerHTML = renderRoundScoreboardView();
        bindRoundScoreboardEvents();
        break;
      case 'final_scores':
        if (!state.game) return setView('home');
        main.innerHTML = renderFinalScoresView();
        bindFinalScoresEvents();
        break;
      default:
        state.view = 'home';
        main.innerHTML = renderHomeView();
        bindHomeEvents();
    }
  }

  /* ---------- 1. Home View ---------- */
  function renderHomeView() {
    let continueHtml = '';
    if (state.game) {
      const g = state.game;
      const standings = getRankedStandings(g);
      const leader = standings[0];
      const summaryScores = standings
        .map((s) => `${s.team.name}: ${formatNumber(s.total)}`)
        .join(' · ');

      const statusLabel = g.finished
        ? 'Completed Game Saved'
        : `Game in Progress · Round ${g.currentRound} of ${TOTAL_ROUNDS}`;
      const btnLabel = g.finished ? 'View Final Scores' : `Continue Round ${g.currentRound}`;

      continueHtml = `
        <section class="continue-banner" aria-label="Saved game">
          <div class="continue-meta">
            <span class="continue-eyebrow">${escapeHtml(statusLabel)}</span>
            <span class="continue-title">${leader ? escapeHtml(leader.team.name) + ' leading' : 'Saved Game'}</span>
            <span class="continue-details">${escapeHtml(summaryScores)}</span>
          </div>
          <button type="button" class="btn btn-light" id="btn-continue-saved">
            ${escapeHtml(btnLabel)}
          </button>
        </section>
      `;
    }

    return `
      <div class="view-animate">
        <header class="home-hero">
          <div class="suit-emblem" aria-hidden="true">
            <span class="suit-black">&spades;</span>
            <span class="suit-red">&hearts;</span>
            <span class="suit-black">&clubs;</span>
            <span class="suit-red">&diams;</span>
          </div>
          <h1 class="home-title">Hand &amp; Foot</h1>
          <p class="home-subtitle">
            Scorekeeper for all 4 rounds. Put your phone down anytime — your scores stay saved right where you left them.
          </p>
        </header>

        ${continueHtml}

        <div class="home-actions">
          <button type="button" class="action-tile primary-tile" id="btn-new-game">
            <span class="action-tile-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <line x1="12" y1="5" x2="12" y2="19"></line>
                <line x1="5" y1="12" x2="19" y2="12"></line>
              </svg>
            </span>
            <span class="action-tile-title">New Game</span>
            <span class="action-tile-desc">Start fresh from Round 1. Choose player count, teams, and player names.</span>
          </button>

          <button type="button" class="action-tile secondary-tile" id="btn-resume-game">
            <span class="action-tile-icon" aria-hidden="true">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="5 3 19 12 5 21 5 3"></polygon>
              </svg>
            </span>
            <span class="action-tile-title">Resume Game</span>
            <span class="action-tile-desc">Pick up a game already underway. Choose the starting round and current team scores.</span>
          </button>
        </div>

        <p class="persistence-note">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path>
            <polyline points="9 12 11 14 15 10"></polyline>
          </svg>
          <span>Auto-saved locally on this device after every entry</span>
        </p>
      </div>
    `;
  }

  function bindHomeEvents() {
    const continueBtn = document.getElementById('btn-continue-saved');
    if (continueBtn) {
      continueBtn.addEventListener('click', () => {
        if (!state.game) return;
        if (state.game.finished) {
          setView('final_scores');
        } else if (state.game.lastScreen === 'round_scoreboard') {
          setView('round_scoreboard');
        } else {
          setView('round_entry');
        }
      });
    }

    document.getElementById('btn-new-game').addEventListener('click', () => {
      const startFresh = () => {
        state.setupDraft = createSetupDraft(4, 1);
        setView('new_players');
      };
      if (hasActiveGame()) {
        openConfirmModal({
          title: 'Start a New Game?',
          message: `You currently have a game in progress on Round ${state.game.currentRound}. Starting a new game will replace it once you begin.`,
          confirmLabel: 'New Game',
          onConfirm: startFresh
        });
      } else {
        startFresh();
      }
    });

    document.getElementById('btn-resume-game').addEventListener('click', () => {
      const startResume = () => {
        state.setupDraft = createSetupDraft(4, 2);
        setView('resume_setup');
      };
      if (hasActiveGame()) {
        openConfirmModal({
          title: 'Resume a Different Game?',
          message: `You currently have a saved game on Round ${state.game.currentRound}. Setting up a resumed game will replace it once you start.`,
          confirmLabel: 'Continue',
          onConfirm: startResume
        });
      } else {
        startResume();
      }
    });
  }

  /* ---------- 2. New Game — Step 1: How Many Players ---------- */
  function renderNewPlayersView() {
    const d = state.setupDraft;

    const countButtons = PLAYER_COUNTS
      .map((n) => {
        const selected = d.playerCount === n ? 'selected' : '';
        const sub = n === 2 ? '1v1' : `${n / 2} teams`;
        return `
          <button type="button" class="choice-btn ${selected}" data-player-count="${n}" id="btn-players-${n}">
            <span>${n}</span>
            <span class="choice-btn-sub">${sub}</span>
          </button>
        `;
      })
      .join('');

    const nextLabel = isPairedCount(d.playerCount)
      ? 'Next: Team &amp; Player Names'
      : 'Next: Player Names';

    return `
      <div class="view-animate">
        <div class="page-header">
          <div class="page-eyebrow">New Game · Step 1 of 2</div>
          <h1 class="page-title">How many players?</h1>
          <p class="page-subtitle">Choose how many people are playing at the table.</p>
        </div>

        <section class="card">
          <div class="count-grid" role="group" aria-label="Number of players">
            ${countButtons}
          </div>
        </section>

        <div class="action-row two-col">
          <button type="button" class="btn btn-secondary" id="btn-new-step1-back">Back</button>
          <button type="button" class="btn btn-primary" id="btn-new-step1-next">${nextLabel}</button>
        </div>
      </div>
    `;
  }

  function bindNewPlayersEvents() {
    document.querySelectorAll('[data-player-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const count = Number(btn.dataset.playerCount);
        state.setupDraft.playerCount = count;
        state.setupDraft.teams = buildTeamsForConfig(count, state.setupDraft.teams);
        persistState();
        render();
      });
    });

    document.getElementById('btn-new-step1-back').addEventListener('click', () => setView('home'));
    document.getElementById('btn-new-step1-next').addEventListener('click', () => setView('new_names'));
  }

  /* ---------- 3. New Game — Step 2: Team & Player Names ---------- */
  function renderNewNamesView() {
    const d = state.setupDraft;
    const isPaired = isPairedCount(d.playerCount);

    const teamBlocks = d.teams
      .map((team, tIdx) => {
        if (isPaired) {
          const playerFields = team.players
            .map(
              (player, pIdx) => `
              <div class="field-group">
                <label class="field-label" for="input-${player.id}">Player ${pIdx + 1}</label>
                <input
                  type="text"
                  class="text-input"
                  id="input-${player.id}"
                  data-team-idx="${tIdx}"
                  data-player-idx="${pIdx}"
                  value="${escapeHtml(player.name)}"
                  placeholder="${escapeHtml(player.placeholder)}"
                  autocomplete="off"
                >
              </div>
            `
            )
            .join('');

          return `
            <div class="team-setup-block">
              <div class="team-setup-header">
                <span class="team-badge">Team ${tIdx + 1}</span>
              </div>
              <div class="field-group">
                <label class="field-label" for="input-${team.id}">Team Name</label>
                <input
                  type="text"
                  class="text-input"
                  id="input-${team.id}"
                  data-team-name-idx="${tIdx}"
                  value="${escapeHtml(team.name)}"
                  placeholder="${escapeHtml(team.placeholder)}"
                  autocomplete="off"
                >
              </div>
              <div class="team-fields-grid two-col mt-12">
                ${playerFields}
              </div>
            </div>
          `;
        }

        const player = team.players[0];
        return `
          <div class="team-setup-block">
            <div class="field-group">
              <label class="field-label" for="input-${player.id}">Player ${tIdx + 1} Name</label>
              <input
                type="text"
                class="text-input"
                id="input-${player.id}"
                data-solo-idx="${tIdx}"
                value="${escapeHtml(player.name)}"
                placeholder="${escapeHtml(player.placeholder)}"
                autocomplete="off"
              >
            </div>
          </div>
        `;
      })
      .join('');

    return `
      <div class="view-animate">
        <div class="page-header">
          <div class="page-eyebrow">New Game · Step 2 of 2</div>
          <h1 class="page-title">${isPaired ? 'Team &amp; Player Names' : 'Player Names'}</h1>
          <p class="page-subtitle">Enter names below, or leave blank to use default labels.</p>
        </div>

        <form id="new-names-form" class="card">
          ${teamBlocks}
          <div class="action-row two-col">
            <button type="button" class="btn btn-secondary" id="btn-new-step2-back">Back</button>
            <button type="submit" class="btn btn-primary" id="btn-start-new-game">Start Round 1</button>
          </div>
        </form>
      </div>
    `;
  }

  function bindNewNamesEvents() {
    document.querySelectorAll('[data-team-name-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const idx = Number(input.dataset.teamNameIdx);
        state.setupDraft.teams[idx].name = input.value;
        persistState();
      });
    });

    document.querySelectorAll('[data-player-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const tIdx = Number(input.dataset.teamIdx);
        const pIdx = Number(input.dataset.playerIdx);
        state.setupDraft.teams[tIdx].players[pIdx].name = input.value;
        persistState();
      });
    });

    document.querySelectorAll('[data-solo-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const tIdx = Number(input.dataset.soloIdx);
        state.setupDraft.teams[tIdx].name = input.value;
        state.setupDraft.teams[tIdx].players[0].name = input.value;
        persistState();
      });
    });

    document.getElementById('btn-new-step2-back').addEventListener('click', () => setView('new_players'));

    document.getElementById('new-names-form').addEventListener('submit', (e) => {
      e.preventDefault();
      launchGameFromDraft({ isResume: false });
    });
  }

  /* ---------- 4. Resume Game Setup View ---------- */
  function renderResumeSetupView() {
    const d = state.setupDraft;
    const isPaired = isPairedCount(d.playerCount);

    const roundBtns = [1, 2, 3, 4]
      .map((r) => {
        const selected = d.startRound === r ? 'selected' : '';
        return `
          <button type="button" class="choice-btn ${selected}" data-start-round="${r}" id="btn-resume-round-${r}">
            <span>Round ${r}</span>
            <span class="choice-btn-sub">${ROUND_MELDS[r]} meld</span>
          </button>
        `;
      })
      .join('');

    const countButtons = PLAYER_COUNTS
      .map((n) => {
        const selected = d.playerCount === n ? 'selected' : '';
        const sub = n === 2 ? '1v1' : `${n / 2} teams`;
        return `
          <button type="button" class="choice-btn ${selected}" data-resume-count="${n}" id="btn-resume-players-${n}">
            <span>${n}</span>
            <span class="choice-btn-sub">${sub}</span>
          </button>
        `;
      })
      .join('');

    const teamBlocks = d.teams
      .map((team, tIdx) => {
        const scoreVal = String(team.startingScore ?? '0');
        const isNeg = scoreVal.trim().startsWith('-');

        const playersHtml = isPaired
          ? `
            <div class="team-fields-grid two-col mt-12">
              ${team.players
                .map(
                  (player, pIdx) => `
                  <div class="field-group">
                    <label class="field-label" for="resume-input-${player.id}">Player ${pIdx + 1}</label>
                    <input
                      type="text"
                      class="text-input"
                      id="resume-input-${player.id}"
                      data-resume-team-idx="${tIdx}"
                      data-resume-player-idx="${pIdx}"
                      value="${escapeHtml(player.name)}"
                      placeholder="${escapeHtml(player.placeholder)}"
                      autocomplete="off"
                    >
                  </div>
                `
                )
                .join('')}
            </div>
          `
          : '';

        return `
          <div class="team-setup-block">
            <div class="team-fields-grid two-col">
              <div class="field-group">
                <label class="field-label" for="resume-name-${team.id}">${isPaired ? `Team ${tIdx + 1} Name` : `Player ${tIdx + 1} Name`}</label>
                <input
                  type="text"
                  class="text-input"
                  id="resume-name-${team.id}"
                  data-resume-name-idx="${tIdx}"
                  value="${escapeHtml(isPaired ? team.name : team.players[0].name)}"
                  placeholder="${escapeHtml(team.placeholder)}"
                  autocomplete="off"
                >
              </div>
              <div class="field-group">
                <label class="field-label" for="resume-score-${team.id}">Starting Score</label>
                <div class="signed-input-wrap">
                  <button
                    type="button"
                    class="sign-toggle-btn ${isNeg ? 'negative-active' : ''}"
                    data-resume-sign-idx="${tIdx}"
                    aria-label="Toggle negative starting score"
                  >${isNeg ? '&minus;' : '+/&minus;'}</button>
                  <input
                    type="text"
                    inputmode="numeric"
                    class="score-input ${isNeg ? 'is-negative' : ''}"
                    id="resume-score-${team.id}"
                    data-resume-score-idx="${tIdx}"
                    value="${escapeHtml(scoreVal)}"
                    placeholder="0"
                    autocomplete="off"
                  >
                </div>
              </div>
            </div>
            ${playersHtml}
          </div>
        `;
      })
      .join('');

    return `
      <div class="view-animate">
        <div class="page-header">
          <div class="page-eyebrow">Resume Game</div>
          <h1 class="page-title">Pick Up Where You Left Off</h1>
          <p class="page-subtitle">Choose the round you are starting on and enter each team's current score.</p>
        </div>

        <form id="resume-setup-form" class="section-stack">
          <section class="card">
            <div class="section-header">
              <h2 class="section-title">Starting Round</h2>
              <span class="section-hint">4 rounds per game</span>
            </div>
            <div class="count-grid" role="group" aria-label="Starting round">
              ${roundBtns}
            </div>
          </section>

          <section class="card">
            <div class="section-header">
              <h2 class="section-title">Players</h2>
            </div>
            <div class="count-grid" role="group" aria-label="Number of players">
              ${countButtons}
            </div>
          </section>

          <section class="card">
            <div class="section-header">
              <h2 class="section-title">${isPaired ? 'Teams, Players &amp; Starting Scores' : 'Players &amp; Starting Scores'}</h2>
            </div>
            ${teamBlocks}
            <div id="resume-validation" class="validation-banner" hidden></div>
          </section>

          <div class="action-row two-col">
            <button type="button" class="btn btn-secondary" id="btn-resume-back">Back</button>
            <button type="submit" class="btn btn-primary" id="btn-start-resumed-game">
              Start at Round ${d.startRound}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  function bindResumeSetupEvents() {
    document.querySelectorAll('[data-start-round]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.setupDraft.startRound = Number(btn.dataset.startRound);
        persistState();
        render();
      });
    });

    document.querySelectorAll('[data-resume-count]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const count = Number(btn.dataset.resumeCount);
        state.setupDraft.playerCount = count;
        state.setupDraft.teams = buildTeamsForConfig(count, state.setupDraft.teams);
        persistState();
        render();
      });
    });

    const isPaired = isPairedCount(state.setupDraft.playerCount);

    document.querySelectorAll('[data-resume-name-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const idx = Number(input.dataset.resumeNameIdx);
        state.setupDraft.teams[idx].name = input.value;
        if (!isPaired) {
          state.setupDraft.teams[idx].players[0].name = input.value;
        }
        persistState();
      });
    });

    document.querySelectorAll('[data-resume-player-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const tIdx = Number(input.dataset.resumeTeamIdx);
        const pIdx = Number(input.dataset.resumePlayerIdx);
        state.setupDraft.teams[tIdx].players[pIdx].name = input.value;
        persistState();
      });
    });

    document.querySelectorAll('[data-resume-score-idx]').forEach((input) => {
      input.addEventListener('input', () => {
        const idx = Number(input.dataset.resumeScoreIdx);
        const cleaned = sanitizeNumericInput(input.value);
        if (cleaned !== input.value) input.value = cleaned;
        state.setupDraft.teams[idx].startingScore = cleaned;
        updateSignedFieldVisual(input, document.querySelector(`[data-resume-sign-idx="${idx}"]`));
        persistState();
      });
    });

    document.querySelectorAll('[data-resume-sign-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.resumeSignIdx);
        const input = document.querySelector(`[data-resume-score-idx="${idx}"]`);
        const nextVal = toggleSignValue(state.setupDraft.teams[idx].startingScore || '0');
        state.setupDraft.teams[idx].startingScore = nextVal;
        if (input) {
          input.value = nextVal;
          updateSignedFieldVisual(input, btn);
          input.focus();
        }
        persistState();
      });
    });

    document.getElementById('btn-resume-back').addEventListener('click', () => setView('home'));

    document.getElementById('resume-setup-form').addEventListener('submit', (e) => {
      e.preventDefault();
      const validationEl = document.getElementById('resume-validation');
      let hasError = false;
      state.setupDraft.teams.forEach((team, idx) => {
        const input = document.querySelector(`[data-resume-score-idx="${idx}"]`);
        const val = parseScoreString(team.startingScore === '' ? '0' : team.startingScore);
        if (Number.isNaN(val)) {
          hasError = true;
          if (input) input.classList.add('input-error');
        } else if (input) {
          input.classList.remove('input-error');
        }
      });

      if (hasError) {
        validationEl.textContent = 'Please enter a valid number for each team\'s starting score.';
        validationEl.hidden = false;
        return;
      }

      launchGameFromDraft({ isResume: true });
    });
  }

  function launchGameFromDraft({ isResume }) {
    const d = state.setupDraft;
    const isPaired = isPairedCount(d.playerCount);

    const teams = d.teams.map((t, tIdx) => {
      const players = t.players.map((p, pIdx) => ({
        id: p.id,
        name: (p.name || '').trim() || p.placeholder || `Player ${pIdx + 1}`
      }));

      const teamName = isPaired
        ? (t.name || '').trim() || t.placeholder || `Team ${tIdx + 1}`
        : players[0].name;

      const parsedStart = isResume ? parseScoreString(t.startingScore === '' ? '0' : t.startingScore) : 0;

      return {
        id: t.id,
        name: teamName,
        startingScore: Number.isNaN(parsedStart) ? 0 : parsedStart,
        players
      };
    });

    const startRound = isResume ? d.startRound : 1;

    state.game = {
      id: `game-${Date.now()}`,
      createdAt: Date.now(),
      isPaired,
      startRound,
      currentRound: startRound,
      finished: false,
      lastScreen: 'round_entry',
      teams,
      rounds: {},
      draftRound: createEmptyRoundDraft(teams)
    };

    setView('round_entry');
  }

  /* ---------- 5. Round Entry View ---------- */
  function renderRoundEntryView() {
    const g = state.game;
    const r = g.currentRound;
    const draft = g.draftRound || createEmptyRoundDraft(g.teams);
    const meld = ROUND_MELDS[r] || 50;

    // 1. Went out first checkboxes
    const wentOutCards = g.teams
      .map((team) => {
        const checked = draft.wentOutTeamId === team.id;
        const playerSub = g.isPaired
          ? `<div class="check-card-players">${escapeHtml(team.players.map((p) => p.name).join(' & '))}</div>`
          : '';
        return `
          <label class="check-card ${checked ? 'checked' : ''}" for="went-out-${team.id}">
            <div class="check-card-left">
              <input
                type="checkbox"
                id="went-out-${team.id}"
                data-went-out-team="${team.id}"
                ${checked ? 'checked' : ''}
              >
              <div>
                <div class="check-card-name">${escapeHtml(team.name)}</div>
                ${playerSub}
              </div>
            </div>
            <span class="bonus-tag">+${WENT_OUT_BONUS}</span>
          </label>
        `;
      })
      .join('');

    // 1b. Optional Deal Bonus checkboxes (one per player, +100 pts)
    const dealBonusIds = Array.isArray(draft.dealBonusPlayerIds) ? draft.dealBonusPlayerIds : [];
    const dealBonusChips = g.teams
      .flatMap((team) => team.players)
      .map((player) => {
        const checked = dealBonusIds.includes(player.id);
        return `
          <label class="chip-check ${checked ? 'checked' : ''}" for="deal-bonus-${player.id}">
            <input
              type="checkbox"
              id="deal-bonus-${player.id}"
              data-deal-bonus-player="${player.id}"
              ${checked ? 'checked' : ''}
            >
            <span>${escapeHtml(player.name)}</span>
          </label>
        `;
      })
      .join('');

    // 2. Team book points (manual with +/- OR Simple mode with Red/Black/Wild steppers)
    ensureBookCounts(g);
    const simpleMode = Boolean(g.bookSimpleMode);
    const bookSectionBody = simpleMode
      ? g.teams
          .map((team) => {
            const counts = draft.bookCounts[team.id] || createEmptyBookCounts();
            const total = computeSimpleBookPoints(counts);
            const rows = [
              { key: 'red', label: 'Red books', pts: '500 pts', allowNeg: false },
              { key: 'black', label: 'Black books', pts: '300 pts', allowNeg: false },
              { key: 'wild', label: 'Wild piles', pts: '1,000 pts', allowNeg: true }
            ]
              .map(({ key, label, pts, allowNeg }) => {
                const count = counts[key] || 0;
                const disableMinus = !allowNeg && count <= 0;
                return `
                  <div class="book-stepper-row">
                    <div class="book-stepper-info">
                      <span class="book-dot ${key}" aria-hidden="true"></span>
                      <span class="book-stepper-name">${label}</span>
                      <span class="book-stepper-pts">${pts}</span>
                    </div>
                    <div class="stepper-control">
                      <button
                        type="button"
                        class="stepper-btn"
                        data-book-step-team="${team.id}"
                        data-book-step-kind="${key}"
                        data-book-step-delta="-1"
                        ${disableMinus ? 'disabled' : ''}
                        aria-label="Decrease ${label} for ${escapeHtml(team.name)}"
                      >&minus;</button>
                      <span class="stepper-count ${count < 0 ? 'is-negative' : ''}" data-book-count-display="${team.id}-${key}">${count}</span>
                      <button
                        type="button"
                        class="stepper-btn"
                        data-book-step-team="${team.id}"
                        data-book-step-kind="${key}"
                        data-book-step-delta="1"
                        aria-label="Increase ${label} for ${escapeHtml(team.name)}"
                      >+</button>
                    </div>
                  </div>
                `;
              })
              .join('');

            return `
              <div class="book-simple-card">
                <div class="book-simple-header">
                  <span class="book-simple-team">${escapeHtml(team.name)}</span>
                  <span class="book-simple-total ${total < 0 ? 'is-negative' : ''}" data-book-total-display="${team.id}">${formatNumber(total)} pts</span>
                </div>
                <div class="book-stepper-list">
                  ${rows}
                </div>
              </div>
            `;
          })
          .join('')
      : g.teams
          .map((team) => {
            const val = draft.bookPoints[team.id] ?? '';
            const isNeg = String(val).trim().startsWith('-');
            return `
              <div class="score-row">
                <div class="score-row-label">
                  <label class="score-row-name" for="book-${team.id}">${escapeHtml(team.name)}</label>
                  <span class="score-row-sub">Red, black &amp; wild books</span>
                </div>
                <div class="score-row-control">
                  <div class="signed-input-wrap">
                    <button
                      type="button"
                      class="sign-toggle-btn ${isNeg ? 'negative-active' : ''}"
                      data-book-sign="${team.id}"
                      aria-label="Toggle positive or negative book points for ${escapeHtml(team.name)}"
                    >${isNeg ? '&minus;' : '+/&minus;'}</button>
                    <input
                      type="text"
                      inputmode="numeric"
                      class="score-input ${isNeg ? 'is-negative' : ''}"
                      id="book-${team.id}"
                      data-book-team="${team.id}"
                      value="${escapeHtml(val)}"
                      placeholder="0"
                      autocomplete="off"
                    >
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

    // 3. Individual player points
    const playerGroups = g.teams
      .map((team) => {
        const rows = team.players
          .map((player) => {
            const val = draft.playerPoints[player.id] ?? '';
            const isNeg = String(val).trim().startsWith('-');
            return `
              <div class="score-row">
                <div class="score-row-label">
                  <label class="score-row-name" for="player-pts-${player.id}">${escapeHtml(player.name)}</label>
                  <span class="score-row-sub">Points</span>
                </div>
                <div class="score-row-control">
                  <div class="signed-input-wrap">
                    <button
                      type="button"
                      class="sign-toggle-btn ${isNeg ? 'negative-active' : ''}"
                      data-player-sign="${player.id}"
                      aria-label="Toggle positive or negative for ${escapeHtml(player.name)}"
                    >${isNeg ? '&minus;' : '+/&minus;'}</button>
                    <input
                      type="text"
                      inputmode="numeric"
                      class="score-input ${isNeg ? 'is-negative' : ''}"
                      id="player-pts-${player.id}"
                      data-player-points="${player.id}"
                      value="${escapeHtml(val)}"
                      placeholder="0"
                      autocomplete="off"
                    >
                  </div>
                </div>
              </div>
            `;
          })
          .join('');

        if (g.isPaired) {
          return `
            <div class="player-team-group">
              <div class="player-group-label">${escapeHtml(team.name)}</div>
              <div class="score-row-list">${rows}</div>
            </div>
          `;
        }
        return `<div class="score-row-list">${rows}</div>`;
      })
      .join('');

    const submitLabel = r === TOTAL_ROUNDS
      ? 'Finish &amp; See Final Scores'
      : `Show Round ${r} Scoreboard`;

    return `
      <div class="view-animate">
        <div class="round-banner">
          <div>
            <div class="page-eyebrow">Round ${r} of ${TOTAL_ROUNDS}</div>
            <h1 class="page-title">Enter Round ${r} Scores</h1>
          </div>
          <span class="meld-badge">${meld} pt minimum meld</span>
        </div>

        <form id="round-entry-form" class="section-stack" novalidate>
          <!-- 1. Went Out First -->
          <section class="card">
            <div class="section-header">
              <h2 class="section-title">Went out first?</h2>
              <span class="section-hint">+${WENT_OUT_BONUS} pt bonus</span>
            </div>
            <div class="went-out-grid ${g.teams.length >= 2 ? 'two-col' : ''}">
              ${wentOutCards}
            </div>
          </section>

          <!-- 1b. Optional Deal Bonus -->
          <section class="card card-compact">
            <div class="section-header">
              <h2 class="section-title">Deal bonus?</h2>
              <span class="section-hint">Optional · +${DEAL_BONUS} pts</span>
            </div>
            <div class="deal-bonus-chips">
              ${dealBonusChips}
            </div>
          </section>

          <!-- 2. Team Book Points -->
          <section class="card">
            <div class="section-header">
              <h2 class="section-title">Team Book Points</h2>
              <label class="mode-switch" for="btn-toggle-simple-books">
                <span>Simple mode</span>
                <button
                  type="button"
                  role="switch"
                  id="btn-toggle-simple-books"
                  class="mode-switch-btn"
                  aria-checked="${simpleMode ? 'true' : 'false'}"
                >
                  <span class="mode-switch-thumb" aria-hidden="true"></span>
                </button>
              </label>
            </div>
            <div class="score-row-list">
              ${bookSectionBody}
            </div>
          </section>

          <!-- 3. Individual Player Points -->
          <section class="card">
            <div class="section-header">
              <h2 class="section-title">Player Points</h2>
              <span class="section-hint">Use +/&minus; for negative scores</span>
            </div>
            ${playerGroups}
            <div id="round-validation" class="validation-banner" hidden></div>
          </section>

          <div class="action-row">
            <button type="submit" class="btn btn-primary btn-block" id="btn-submit-round">
              ${submitLabel}
            </button>
          </div>
        </form>
      </div>
    `;
  }

  function bindRoundEntryEvents() {
    const g = state.game;
    if (!g.draftRound) g.draftRound = createEmptyRoundDraft(g.teams);
    if (!Array.isArray(g.draftRound.dealBonusPlayerIds)) {
      g.draftRound.dealBonusPlayerIds = [];
    }
    ensureBookCounts(g);

    // Went out first checkboxes (mutually exclusive, toggleable)
    document.querySelectorAll('[data-went-out-team]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const teamId = cb.dataset.wentOutTeam;
        g.draftRound.wentOutTeamId = cb.checked ? teamId : null;
        document.querySelectorAll('[data-went-out-team]').forEach((other) => {
          const isMatch = other.dataset.wentOutTeam === g.draftRound.wentOutTeamId;
          other.checked = isMatch;
          const card = other.closest('.check-card');
          if (card) card.classList.toggle('checked', isMatch);
        });
        persistState();
      });
    });

    // Optional Deal Bonus checkboxes (+100 pts per checked player)
    document.querySelectorAll('[data-deal-bonus-player]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const playerId = cb.dataset.dealBonusPlayer;
        const set = new Set(g.draftRound.dealBonusPlayerIds || []);
        if (cb.checked) {
          set.add(playerId);
        } else {
          set.delete(playerId);
        }
        g.draftRound.dealBonusPlayerIds = Array.from(set);
        const chip = cb.closest('.chip-check');
        if (chip) chip.classList.toggle('checked', cb.checked);
        persistState();
      });
    });

    // Simple mode toggle for Team Book Points
    const simpleToggleBtn = document.getElementById('btn-toggle-simple-books');
    if (simpleToggleBtn) {
      simpleToggleBtn.addEventListener('click', () => {
        g.bookSimpleMode = !g.bookSimpleMode;
        if (g.bookSimpleMode) {
          g.teams.forEach((team) => {
            g.draftRound.bookPoints[team.id] = String(
              computeSimpleBookPoints(g.draftRound.bookCounts[team.id])
            );
          });
        }
        persistState();
        render();
      });
    }

    // Simple mode +/- steppers for Red, Black, and Wild piles
    document.querySelectorAll('[data-book-step-team]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const teamId = btn.dataset.bookStepTeam;
        const kind = btn.dataset.bookStepKind;
        const delta = Number(btn.dataset.bookStepDelta);
        const counts = g.draftRound.bookCounts[teamId];
        let next = (counts[kind] || 0) + delta;
        if (kind !== 'wild' && next < 0) next = 0;
        counts[kind] = next;

        const total = computeSimpleBookPoints(counts);
        g.draftRound.bookPoints[teamId] = String(total);

        const countEl = document.querySelector(`[data-book-count-display="${teamId}-${kind}"]`);
        if (countEl) {
          countEl.textContent = String(next);
          countEl.classList.toggle('is-negative', next < 0);
        }
        if (kind !== 'wild') {
          const minusBtn = document.querySelector(
            `[data-book-step-team="${teamId}"][data-book-step-kind="${kind}"][data-book-step-delta="-1"]`
          );
          if (minusBtn) minusBtn.disabled = next <= 0;
        }
        const totalEl = document.querySelector(`[data-book-total-display="${teamId}"]`);
        if (totalEl) {
          totalEl.textContent = `${formatNumber(total)} pts`;
          totalEl.classList.toggle('is-negative', total < 0);
        }
        persistState();
      });
    });

    // Manual team book points inputs
    document.querySelectorAll('[data-book-team]').forEach((input) => {
      input.addEventListener('input', () => {
        const teamId = input.dataset.bookTeam;
        const cleaned = sanitizeNumericInput(input.value);
        if (cleaned !== input.value) input.value = cleaned;
        g.draftRound.bookPoints[teamId] = cleaned;
        input.classList.remove('input-error');
        const signBtn = document.querySelector(`[data-book-sign="${teamId}"]`);
        updateSignedFieldVisual(input, signBtn);
        persistState();
      });
    });

    // Manual team book points +/- toggle buttons
    document.querySelectorAll('[data-book-sign]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const teamId = btn.dataset.bookSign;
        const input = document.querySelector(`[data-book-team="${teamId}"]`);
        const current = g.draftRound.bookPoints[teamId] ?? '';
        const nextVal = toggleSignValue(current);
        g.draftRound.bookPoints[teamId] = nextVal;
        if (input) {
          input.value = nextVal;
          input.classList.remove('input-error');
          updateSignedFieldVisual(input, btn);
          input.focus();
        }
        persistState();
      });
    });

    // Player points inputs
    document.querySelectorAll('[data-player-points]').forEach((input) => {
      input.addEventListener('input', () => {
        const playerId = input.dataset.playerPoints;
        const cleaned = sanitizeNumericInput(input.value);
        if (cleaned !== input.value) input.value = cleaned;
        g.draftRound.playerPoints[playerId] = cleaned;
        input.classList.remove('input-error');
        const signBtn = document.querySelector(`[data-player-sign="${playerId}"]`);
        updateSignedFieldVisual(input, signBtn);
        persistState();
      });
    });

    // Player +/- toggle buttons
    document.querySelectorAll('[data-player-sign]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const playerId = btn.dataset.playerSign;
        const input = document.querySelector(`[data-player-points="${playerId}"]`);
        const current = g.draftRound.playerPoints[playerId] ?? '';
        const nextVal = toggleSignValue(current);
        g.draftRound.playerPoints[playerId] = nextVal;
        if (input) {
          input.value = nextVal;
          input.classList.remove('input-error');
          updateSignedFieldVisual(input, btn);
          input.focus();
        }
        persistState();
      });
    });

    // Submit round
    document.getElementById('round-entry-form').addEventListener('submit', (e) => {
      e.preventDefault();
      submitCurrentRound();
    });
  }

  function submitCurrentRound() {
    const g = state.game;
    const draft = g.draftRound;
    ensureBookCounts(g);
    const validationEl = document.getElementById('round-validation');
    let firstInvalid = null;

    const parsedBooks = {};
    const parsedPlayers = {};
    const savedBookCounts = {};

    g.teams.forEach((team) => {
      savedBookCounts[team.id] = { ...(draft.bookCounts[team.id] || createEmptyBookCounts()) };
      if (g.bookSimpleMode) {
        parsedBooks[team.id] = computeSimpleBookPoints(savedBookCounts[team.id]);
      } else {
        const bookInput = document.querySelector(`[data-book-team="${team.id}"]`);
        const bookVal = parseScoreString(draft.bookPoints[team.id]);
        if (Number.isNaN(bookVal)) {
          if (bookInput) {
            bookInput.classList.add('input-error');
            if (!firstInvalid) firstInvalid = bookInput;
          }
        } else {
          parsedBooks[team.id] = bookVal;
        }
      }

      team.players.forEach((player) => {
        const pInput = document.querySelector(`[data-player-points="${player.id}"]`);
        const pVal = parseScoreString(draft.playerPoints[player.id]);
        if (Number.isNaN(pVal)) {
          if (pInput) {
            pInput.classList.add('input-error');
            if (!firstInvalid) firstInvalid = pInput;
          }
        } else {
          parsedPlayers[player.id] = pVal;
        }
      });
    });

    if (firstInvalid) {
      validationEl.textContent = 'Please enter a number for every team book score and player score (enter 0 if none).';
      validationEl.hidden = false;
      firstInvalid.focus();
      firstInvalid.scrollIntoView({ behavior: 'smooth', block: 'center' });
      return;
    }

    const dealBonusIds = Array.isArray(draft.dealBonusPlayerIds) ? [...draft.dealBonusPlayerIds] : [];
    const teamTotals = {};
    g.teams.forEach((team) => {
      const wentOutBonus = draft.wentOutTeamId === team.id ? WENT_OUT_BONUS : 0;
      const dealBonusCount = team.players.filter((p) => dealBonusIds.includes(p.id)).length;
      const dealBonus = dealBonusCount * DEAL_BONUS;
      const books = parsedBooks[team.id];
      const playersSum = team.players.reduce((sum, p) => sum + parsedPlayers[p.id], 0);
      teamTotals[team.id] = wentOutBonus + dealBonus + books + playersSum;
    });

    g.rounds[g.currentRound] = {
      roundNumber: g.currentRound,
      wentOutTeamId: draft.wentOutTeamId,
      dealBonusPlayerIds: dealBonusIds,
      bookPoints: parsedBooks,
      bookCounts: savedBookCounts,
      playerPoints: parsedPlayers,
      teamTotals
    };

    if (g.currentRound >= TOTAL_ROUNDS) {
      g.finished = true;
      g.lastScreen = 'final_scores';
      setView('final_scores');
    } else {
      g.lastScreen = 'round_scoreboard';
      setView('round_scoreboard');
    }
  }

  /* ---------- 6. Round Scoreboard View (After Rounds 1–3) ---------- */
  function renderRoundScoreboardView() {
    const g = state.game;
    const r = g.currentRound;
    const roundRec = g.rounds[r];
    const standings = getRankedStandings(g, r);

    const standingsHtml = standings
      .map((item) => {
        const roundDelta = roundRec ? roundRec.teamTotals[item.team.id] : 0;
        const playerSub = g.isPaired
          ? `<div class="standing-players">${escapeHtml(item.team.players.map((p) => p.name).join(' & '))}</div>`
          : '';
        return `
          <div class="standing-card ${item.rank === 1 ? 'is-leader' : ''}">
            <div class="standing-left">
              <span class="rank-circle">#${item.rank}</span>
              <div>
                <div class="standing-team-name">${escapeHtml(item.team.name)}</div>
                ${playerSub}
              </div>
            </div>
            <div class="standing-right">
              <div class="standing-total ${item.total < 0 ? 'is-negative' : ''}">${formatNumber(item.total)}</div>
              <div class="standing-delta ${roundDelta < 0 ? 'is-negative' : ''}">Rd ${r}: ${formatSigned(roundDelta)}</div>
            </div>
          </div>
        `;
      })
      .join('');

    const breakdownHtml = renderRoundBreakdownList(g, roundRec);
    const historyTableHtml = renderHistoryTable(g, r);

    return `
      <div class="view-animate section-stack">
        <div class="round-banner">
          <div>
            <div class="page-eyebrow">Scoreboard · Round ${r} of ${TOTAL_ROUNDS}</div>
            <h1 class="page-title">Standings After Round ${r}</h1>
          </div>
          <button type="button" class="btn btn-ghost" id="btn-edit-round">Edit Round ${r}</button>
        </div>

        <section class="card">
          <div class="section-header">
            <h2 class="section-title">Current Totals</h2>
          </div>
          <div class="standings-list">
            ${standingsHtml}
          </div>
        </section>

        <section class="card">
          <div class="section-header">
            <h2 class="section-title">Round ${r} Breakdown</h2>
          </div>
          ${breakdownHtml}
        </section>

        <section class="card">
          <div class="section-header">
            <h2 class="section-title">Score Sheet</h2>
          </div>
          ${historyTableHtml}
        </section>

        <div class="action-row two-col">
          <button type="button" class="btn btn-secondary" id="btn-finish-game">Finish Game</button>
          <button type="button" class="btn btn-primary" id="btn-next-round">Next Round (Round ${r + 1})</button>
        </div>
      </div>
    `;
  }

  function bindRoundScoreboardEvents() {
    const g = state.game;

    document.getElementById('btn-edit-round').addEventListener('click', () => {
      loadRoundIntoDraft(g, g.currentRound);
      g.lastScreen = 'round_entry';
      setView('round_entry');
    });

    document.getElementById('btn-next-round').addEventListener('click', () => {
      g.currentRound += 1;
      if (g.rounds[g.currentRound]) {
        loadRoundIntoDraft(g, g.currentRound);
      } else {
        g.draftRound = createEmptyRoundDraft(g.teams);
      }
      g.lastScreen = 'round_entry';
      setView('round_entry');
    });

    document.getElementById('btn-finish-game').addEventListener('click', () => {
      openConfirmModal({
        title: 'Finish Game Early?',
        message: `You have completed through Round ${g.currentRound}. Finish now and view the Final Scores screen?`,
        confirmLabel: 'Finish Game',
        onConfirm: () => {
          g.finished = true;
          g.lastScreen = 'final_scores';
          setView('final_scores');
        }
      });
    });
  }

  /* ---------- 7. Final Scores View ---------- */
  function renderFinalScoresView() {
    const g = state.game;
    const lastRound = getLastCompletedRound(g) || g.currentRound;
    const standings = getRankedStandings(g, lastRound);
    const topScore = standings[0]?.total ?? 0;
    const winners = standings.filter((s) => s.total === topScore);
    const isTie = winners.length > 1;

    const winnerEyebrow = isTie ? 'Final Result · Tie Game' : 'Game Winner';
    const winnerTitle = winners.map((w) => w.team.name).join(' & ');
    const winnerPlayers = !isTie && g.isPaired
      ? winners[0].team.players.map((p) => p.name).join(' & ')
      : `Completed through Round ${lastRound} of ${TOTAL_ROUNDS}`;

    const standingsHtml = standings
      .map((item) => {
        const playerSub = g.isPaired
          ? `<div class="standing-players">${escapeHtml(item.team.players.map((p) => p.name).join(' & '))}</div>`
          : '';
        return `
          <div class="standing-card ${item.rank === 1 ? 'is-leader' : ''}">
            <div class="standing-left">
              <span class="rank-circle">#${item.rank}</span>
              <div>
                <div class="standing-team-name">${escapeHtml(item.team.name)}</div>
                ${playerSub}
              </div>
            </div>
            <div class="standing-right">
              <div class="standing-total ${item.total < 0 ? 'is-negative' : ''}">${formatNumber(item.total)}</div>
              <div class="standing-players">Final Total</div>
            </div>
          </div>
        `;
      })
      .join('');

    const historyTableHtml = renderHistoryTable(g, lastRound);

    return `
      <div class="view-animate section-stack">
        <section class="winner-hero" aria-label="Winner">
          <div class="winner-crown" aria-hidden="true">
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M6 9H4.5a2.5 2.5 0 0 1 0-5H6"></path>
              <path d="M18 9h1.5a2.5 2.5 0 0 0 0-5H18"></path>
              <path d="M4 22h16"></path>
              <path d="M10 14.66V17c0 .55-.47.98-.97 1.21C7.85 18.75 7 20.24 7 22"></path>
              <path d="M14 14.66V17c0 .55.47.98.97 1.21C16.15 18.75 17 20.24 17 22"></path>
              <path d="M18 2H6v7a6 6 0 0 0 12 0V2Z"></path>
            </svg>
          </div>
          <div class="winner-eyebrow">${escapeHtml(winnerEyebrow)}</div>
          <h1 class="winner-name">${escapeHtml(winnerTitle)}</h1>
          <div class="winner-score">${formatNumber(topScore)} pts</div>
          <div class="winner-sub">${escapeHtml(winnerPlayers)}</div>
        </section>

        <section class="card">
          <div class="section-header">
            <h2 class="section-title">Final Standings</h2>
            <button type="button" class="btn btn-ghost" id="btn-edit-last-round">Edit Round ${lastRound}</button>
          </div>
          <div class="standings-list">
            ${standingsHtml}
          </div>
        </section>

        <section class="card">
          <div class="section-header">
            <h2 class="section-title">Complete Score Sheet</h2>
          </div>
          ${historyTableHtml}
        </section>

        <div class="action-row two-col">
          <button type="button" class="btn btn-secondary" id="btn-final-home">Back to Home</button>
          <button type="button" class="btn btn-primary" id="btn-final-new-game">Play New Game</button>
        </div>
      </div>
    `;
  }

  function bindFinalScoresEvents() {
    const g = state.game;
    const lastRound = getLastCompletedRound(g) || g.currentRound;

    document.getElementById('btn-edit-last-round').addEventListener('click', () => {
      g.finished = false;
      g.currentRound = lastRound;
      loadRoundIntoDraft(g, lastRound);
      g.lastScreen = 'round_entry';
      setView('round_entry');
    });

    document.getElementById('btn-final-home').addEventListener('click', () => {
      setView('home');
    });

    document.getElementById('btn-final-new-game').addEventListener('click', () => {
      const totalPlayers = g.teams.reduce((sum, t) => sum + t.players.length, 0);
      state.setupDraft = createSetupDraft(totalPlayers, 1);
      // Pre-fill existing names for quick rematch!
      state.setupDraft.teams = g.teams.map((t, idx) => ({
        id: t.id,
        name: t.name,
        placeholder: g.isPaired ? `Team ${idx + 1}` : `Player ${idx + 1}`,
        startingScore: '0',
        players: t.players.map((p, pIdx) => ({
          id: p.id,
          name: p.name,
          placeholder: `Player ${pIdx + 1}`
        }))
      }));
      setView('new_players');
    });
  }

  /* ========================================================================
     Shared Table & Breakdown Builders
     ======================================================================== */
  function renderRoundBreakdownList(game, roundRec) {
    if (!roundRec) return '';
    const dealIds = Array.isArray(roundRec.dealBonusPlayerIds) ? roundRec.dealBonusPlayerIds : [];
    const items = game.teams
      .map((team) => {
        const bonus = roundRec.wentOutTeamId === team.id ? WENT_OUT_BONUS : 0;
        const dealBonusPlayers = team.players.filter((p) => dealIds.includes(p.id));
        const books = roundRec.bookPoints[team.id] ?? 0;
        const total = roundRec.teamTotals[team.id] ?? 0;

        const parts = [];
        if (bonus > 0) {
          parts.push(`<span class="breakdown-part">Went out: <strong>+${bonus}</strong></span>`);
        }
        dealBonusPlayers.forEach((p) => {
          parts.push(
            `<span class="breakdown-part">Deal bonus (${escapeHtml(p.name)}): <strong>+${DEAL_BONUS}</strong></span>`
          );
        });
        parts.push(`<span class="breakdown-part">Books: <strong>${formatNumber(books)}</strong></span>`);
        team.players.forEach((player) => {
          const pts = roundRec.playerPoints[player.id] ?? 0;
          parts.push(
            `<span class="breakdown-part">${escapeHtml(player.name)}: <strong>${formatSigned(pts)}</strong></span>`
          );
        });

        return `
          <div class="breakdown-item">
            <div class="breakdown-top">
              <span class="breakdown-team">${escapeHtml(team.name)}</span>
              <span class="breakdown-sum ${total < 0 ? 'neg' : ''}">${formatSigned(total)}</span>
            </div>
            <div class="breakdown-parts">${parts.join('')}</div>
          </div>
        `;
      })
      .join('');

    return `<div class="breakdown-list">${items}</div>`;
  }

  function renderHistoryTable(game, upToRound) {
    const showStart = hasAnyStartingScores(game);
    const roundCols = [];
    for (let r = game.startRound; r <= upToRound; r++) {
      if (game.rounds[r]) roundCols.push(r);
    }

    const headCols = [
      '<th>Team</th>',
      showStart ? '<th>Start</th>' : '',
      ...roundCols.map((r) => `<th>Rd ${r}</th>`),
      '<th>Total</th>'
    ].join('');

    const standings = getRankedStandings(game, upToRound);
    const bodyRows = standings
      .map(({ team, total }) => {
        const startCell = showStart
          ? `<td class="num ${team.startingScore < 0 ? 'neg' : ''}">${formatNumber(team.startingScore)}</td>`
          : '';
        const roundCells = roundCols
          .map((r) => {
            const val = game.rounds[r].teamTotals[team.id] ?? 0;
            return `<td class="num ${val < 0 ? 'neg' : ''}">${formatSigned(val)}</td>`;
          })
          .join('');
        return `
          <tr>
            <td><strong>${escapeHtml(team.name)}</strong></td>
            ${startCell}
            ${roundCells}
            <td class="num total-col ${total < 0 ? 'neg' : ''}">${formatNumber(total)}</td>
          </tr>
        `;
      })
      .join('');

    return `
      <div class="table-scroll">
        <table class="score-table">
          <thead><tr>${headCols}</tr></thead>
          <tbody>${bodyRows}</tbody>
        </table>
      </div>
    `;
  }

  /* ========================================================================
     Input Helpers
     ======================================================================== */
  function loadRoundIntoDraft(game, roundNum) {
    const rec = game.rounds[roundNum];
    if (!rec) {
      game.draftRound = createEmptyRoundDraft(game.teams);
      return;
    }
    const bookPoints = {};
    const bookCounts = {};
    const playerPoints = {};
    game.teams.forEach((team) => {
      bookPoints[team.id] = String(rec.bookPoints[team.id] ?? '');
      const savedCounts = rec.bookCounts && rec.bookCounts[team.id];
      bookCounts[team.id] = savedCounts
        ? { red: savedCounts.red || 0, black: savedCounts.black || 0, wild: savedCounts.wild || 0 }
        : createEmptyBookCounts();
      team.players.forEach((player) => {
        playerPoints[player.id] = String(rec.playerPoints[player.id] ?? '');
      });
    });
    game.draftRound = {
      wentOutTeamId: rec.wentOutTeamId || null,
      dealBonusPlayerIds: Array.isArray(rec.dealBonusPlayerIds) ? [...rec.dealBonusPlayerIds] : [],
      bookPoints,
      bookCounts,
      playerPoints
    };
  }

  function sanitizeNumericInput(val) {
    // Allow optional leading '-' and digits only
    let s = String(val).replace(/[^\d-]/g, '');
    const neg = s.startsWith('-');
    s = s.replace(/-/g, '');
    return neg ? `-${s}` : s;
  }

  function toggleSignValue(raw) {
    const str = String(raw || '').trim();
    if (str === '' || str === '0') return '-';
    if (str === '-') return '';
    if (str.startsWith('-')) return str.slice(1);
    return `-${str}`;
  }

  function updateSignedFieldVisual(input, btn) {
    const isNeg = String(input.value || '').trim().startsWith('-');
    input.classList.toggle('is-negative', isNeg);
    if (btn) {
      btn.classList.toggle('negative-active', isNeg);
      btn.innerHTML = isNeg ? '&minus;' : '+/&minus;';
    }
  }

  /* ========================================================================
     Global Listeners & Bootstrapping
     ======================================================================== */
  function bindGlobalChrome() {
    document.getElementById('btn-nav-home').addEventListener('click', () => {
      setView('home');
    });

    document.getElementById('confirm-modal-cancel').addEventListener('click', closeConfirmModal);
    document.getElementById('confirm-modal-ok').addEventListener('click', () => {
      const fn = modalCallback;
      closeConfirmModal();
      if (typeof fn === 'function') fn();
    });

    document.getElementById('confirm-modal').addEventListener('click', (e) => {
      if (e.target.id === 'confirm-modal') closeConfirmModal();
    });

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !document.getElementById('confirm-modal').hidden) {
        closeConfirmModal();
      }
    });

    // Guarantee flush when user locks phone, switches apps, or closes tab
    const flushNow = () => Persistence.saveSync(state);
    window.addEventListener('pagehide', flushNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushNow();
      }
    });
  }

  async function init() {
    Persistence.requestPersistentStorage();
    bindGlobalChrome();

    // Load synchronously from localStorage first for instant paint
    let restored = Persistence.loadSync();

    // If localStorage was cleared by OS/browser, recover from IndexedDB
    if (!restored) {
      restored = await Persistence.loadIDB();
      if (restored) {
        Persistence.saveSync(restored);
      }
    }

    if (restored && typeof restored === 'object' && restored.version === 1) {
      state = {
        ...createDefaultState(),
        ...restored
      };
      // Ensure setupDraft is well-formed
      if (!state.setupDraft || !Array.isArray(state.setupDraft.teams)) {
        state.setupDraft = createSetupDraft();
      }
    }

    render();

    // Register service worker for offline reliability on GitHub Pages
    if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
      navigator.serviceWorker.register('./sw.js').catch(() => {});
    }
  }

  init();
})();
