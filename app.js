    let DATA = null;
    let PUBLIC_DATA = null;
    let PRIVATE_DATA = null;
    let isVipUnlocked = false;
    let currentPosFilter = 'ALL';
    let countdownInterval = null;
    let selectedVipGw = null;
    let radarChart = null;
    let rankChart = null;

    function decodeVaultBase64(value) {
      return Uint8Array.from(atob(value), char => char.charCodeAt(0));
    }

    async function decryptVipPayload(passphrase) {
      const envelope = PUBLIC_DATA?.vip_vault_encrypted;
      if (!envelope) throw new Error('Vault mã hóa chưa được tạo');
      if (!window.crypto?.subtle || envelope.version !== 1 || envelope.algorithm !== 'AES-256-GCM' || envelope.kdf !== 'PBKDF2-SHA256') {
        throw new Error('Trình duyệt hoặc định dạng Vault không được hỗ trợ');
      }
      if (!Number.isInteger(envelope.iterations) || envelope.iterations < 600000 || envelope.iterations > 1000000) {
        throw new Error('Tham số dẫn xuất khóa không hợp lệ');
      }

      const salt = decodeVaultBase64(envelope.salt);
      const nonce = decodeVaultBase64(envelope.nonce);
      const ciphertext = decodeVaultBase64(envelope.ciphertext);
      if (salt.length !== 16 || nonce.length !== 12 || ciphertext.length < 17) throw new Error('Gói Vault không hợp lệ');

      const material = await window.crypto.subtle.importKey(
        'raw', new TextEncoder().encode(passphrase), 'PBKDF2', false, ['deriveKey']
      );
      const key = await window.crypto.subtle.deriveKey(
        { name: 'PBKDF2', salt, iterations: envelope.iterations, hash: 'SHA-256' },
        material,
        { name: 'AES-GCM', length: 256 },
        false,
        ['decrypt']
      );
      const plaintext = await window.crypto.subtle.decrypt({ name: 'AES-GCM', iv: nonce }, key, ciphertext);
      const payload = JSON.parse(new TextDecoder().decode(plaintext));
      if (!payload.vip_vault || !Array.isArray(payload.vip_vault.squad)
          || !Array.isArray(payload.league_ioc) || !payload.league_ioc_squads) {
        throw new Error('Nội dung Vault không đúng schema');
      }
      return payload;
    }

    async function loadLiveData() {
      const icon = document.getElementById('refresh-icon');
      icon.classList.add('fa-spin');
      try {
        const res = await fetch('./data.json?v=' + Date.now());
        if (!res.ok) throw new Error('Failed to load data.json');
        PUBLIC_DATA = await res.json();
        DATA = PUBLIC_DATA;
        renderAll();
        if (window.HUB_MODE === 'ioc' && !isVipUnlocked) {
          document.querySelectorAll('#password-modal button[onclick="togglePasswordModal()"]')
            .forEach(button => button.classList.add('hidden'));
          openPasswordModal();
        }
      } catch (err) {
        console.error('Data sync error:', err);
        document.getElementById('sync-timestamp').textContent = 'Lỗi tải dữ liệu. Vui lòng thử lại.';
      } finally {
        setTimeout(() => icon.classList.remove('fa-spin'), 400);
      }
    }

    let pitchDoughnut = null;
    let currentPitchPlayers = {};
    let turnChart = null;
    let allSeasonChart = null;

    let selectedReplayGw = 10;
    let gwReplayTimer = null;
    let banterTickerTimer = null;
    let banterTickerDueAt = 0;
    let banterTickerRemainingMs = 12000;
    let banterTickerLines = [];
    let banterTickerIndex = 0;
    let banterTickerResizeFrame = 0;

    function renderAll() {
      if (!DATA) return;
      const syncLabel = document.getElementById('sync-timestamp');
      syncLabel.textContent = `Đồng bộ tự động: ${DATA.updated_at} • Sau GW${DATA.current_gw}`;
      syncLabel.title = syncLabel.textContent;
      selectedReplayGw = DATA.current_gw || 10;
      startCountdown();
      startBanterTicker();
      renderManagerShowcase();
      renderHeroCards();
      renderTurn1Awards();
      renderLeague124();
      renderChipMatrix();
      renderLeagueIOC();
      renderTurnChart();
      renderAllSeasonChart();
      renderGwReplay(selectedReplayGw);
      renderPainGloryTable();
      populateSimManagers();
      runWhatIfSim();
      populatePitchSelector();
      renderPitchView();
      populateClashManagers();
      renderSquadClash();
      renderLeagueOwnershipMeta();
      populateRadarSelectors();
      renderWatchdog();
      renderCaptaincy();
      renderMarketTable();
      renderFixtureTable();
      renderVipVault();
    }

    const HLV_LABEL_MAP = {
      'Bao Bui': 'HLV Bảo',
      'Cận VIP': 'HLV Tít',
      'SNAL': 'HLV Cương',
      'FC K': 'HLV iKen',
      'Ninh SS': 'HLV Ninh',
      'Ngocdao': 'HLV Ngọc',
      'XOẠC-UNITED': 'HLV Tệ',
      'HELL_BOY Ψ (☆ ｗ ☆) Ψ': 'HLV Tóc Maz',
      'Phấn Đào': 'HLV Huy Anh',
      'Pending Moderation': 'HLV Hoàng',
      'hoheheho': 'HLV Tùng Lâm',
      "Dương's Team": 'HLV Dương Đắc'
    };

    function getHlvLabel(teamName, rawManager) {
      if (HLV_LABEL_MAP[teamName]) return HLV_LABEL_MAP[teamName];
      if (!rawManager) return 'HLV';
      return rawManager.startsWith('HLV ') ? rawManager : `HLV ${rawManager}`;
    }

    function formatLeagueTeamName(teamName) {
      const name = String(teamName ?? '').trim();
      if (!name) return '';
      return /^FC\b/i.test(name) ? name : `FC ${name}`;
    }

    function getDisplayRank(teamName, fallbackRank) {
      if (DATA && DATA.league_124) {
        const idx = DATA.league_124.findIndex(x => x.team === teamName);
        if (idx >= 0) return idx + 1;
      }
      return fallbackRank;
    }

    function getManagerMap() {
      const m = {};
      if (DATA && DATA.league_124) {
        DATA.league_124.forEach(s => { m[s.team] = getHlvLabel(s.team, s.manager); });
      }
      return m;
    }

    function teamWithManager(teamName) {
      const hlv = getHlvLabel(teamName, DATA?.league_124?.find(x => x.team === teamName)?.manager);
      return `${formatLeagueTeamName(teamName)} (${hlv})`;
    }

    function getTurn1Benefactors() {
      const league = DATA?.league_124;
      if (!Array.isArray(league) || !DATA?.points_progression) return [];
      const scored = league.map(item => ({
        ...item,
        turn1Score: Number(DATA.points_progression[item.team]?.[9])
      })).filter(item => Number.isFinite(item.turn1Score));
      if (!scored.length) return [];
      const lowestScore = Math.min(...scored.map(item => item.turn1Score));
      const tiedAtBottom = scored.filter(item => item.turn1Score === lowestScore);
      const diamondTeams = new Set(getSeasonDiamondSponsors().map(item => item.team));
      const candidates = tiedAtBottom.filter(item => !diamondTeams.has(item.team));
      const eligible = candidates.length ? candidates : tiedAtBottom;
      eligible.sort((a, b) => (Number(a.total) || 0) - (Number(b.total) || 0)
        || getHlvLabel(a.team, a.manager).localeCompare(getHlvLabel(b.team, b.manager), 'vi'));
      return eligible.slice(0, 1);
    }

    function getSeasonDiamondSponsors() {
      const league = DATA?.league_124;
      if (!Array.isArray(league) || !league.length) return [];
      const scored = league.map(item => ({ ...item, seasonScore: Number(item.total) }))
        .filter(item => Number.isFinite(item.seasonScore));
      if (!scored.length) return [];
      const lowestScore = Math.min(...scored.map(item => item.seasonScore));
      return scored.filter(item => item.seasonScore === lowestScore);
    }

    function getBanterLines() {
      if (!DATA || !DATA.league_124) return [];
      const l = DATA.league_124;
      const hlvName = item => item ? getHlvLabel(item.team, item.manager) : 'HLV';
      const seasonStandings = [...l].sort((a, b) => (b.total || 0) - (a.total || 0));
      const top1 = seasonStandings[0] || l[0];
      const top2 = seasonStandings[1] || l[1];
      const turn1Benefactors = getTurn1Benefactors();
      const maxBench = [...l].sort((a, b) => (b.bench_wasted || 0) - (a.bench_wasted || 0))[0];
      const maxHit = [...l].sort((a, b) => (b.total_hits || 0) - (a.total_hits || 0))[0];
      const turn2Standings = [...l].sort((a, b) => (b.turn2_pts || 0) - (a.turn2_pts || 0));
      const turn2Leader = turn2Standings[0];
      const turn2Runner = turn2Standings[1];
      const currentGw = Number(DATA.current_gw || 0);
      const currentGwIndex = Math.max(0, currentGw - 1);
      const gwPoints = team => DATA.gw_points_progression?.[team]?.[currentGwIndex] || 0;
      const gwLeader = [...l].sort((a, b) => gwPoints(b.team) - gwPoints(a.team))[0];
      const top1Total = Number(top1?.total || 0);
      const top2Total = Number(top2?.total || 0);
      const leadersLine = top1Total === top2Total
        ? `🏆 ${hlvName(top1)} và ${hlvName(top2)} cùng ${top1Total}đ — bảng điểm hòa tới mức chiếc cúp xin vào phòng VAR!`
        : `🏆 ${hlvName(top1)} dẫn đầu ${top1Total}đ, ${hlvName(top2)} bám đuổi ${top2Total}đ — cúp vàng vừa trao đã nghe tiếng bước chân phía sau!`;
      const chotChang = l.map(t => DATA.points_progression?.[t.team]?.[9]);
      const pair = chotChang.every(Number.isFinite) ? l.filter((_, i) => chotChang[i] === Math.min(...chotChang)) : [];
      const turn1Benefactor = turn1Benefactors[0];
      const turn1BenefactorLine = turn1Benefactor
        ? `🎖️ Chặng 1: ${hlvName(turn1Benefactor)} nhận suất Nhà Hảo Tâm duy nhất ở mốc ${turn1Benefactor.turn1Score}đ — BTC trao một huy hiệu, khỏi cần VAR!`
        : '🎖️ Chặng 1: BTC đang chờ đủ dữ liệu GW10 để chốt danh hiệu Nhà Hảo Tâm.';
      return [
        leadersLine,
        ...(pair.length === 2 ? [`⚔️ Tuyệt Đại Song Kiêu · ${pair.map(hlvName).join(' và ')} cùng ${Math.min(...chotChang)}đ Chặng 1. Giang hồ đua nước rút, hai cao thủ nhường nhau về trước!`] : []),
        `⚽ GW${currentGw}: ${hlvName(gwLeader)} nổ ${gwPoints(gwLeader?.team)}đ — điểm bay như pháo hoa, hàng xóm tưởng giao thừa!`,
        `🪑 Ghế sub ${hlvName(maxBench)} có mỏ vàng ${maxBench?.bench_wasted || 0}đ — deadline đóng cửa, giờ đào bằng… ánh mắt!`,
        `💸 ${hlvName(maxHit)} trừ ${maxHit?.total_hits || 0}đ phí hit — chuyến đi chợ chưa rõ lời, hóa đơn giao tận nhà!`,
        turn1BenefactorLine,
        `🔥 Chặng 2: ${hlvName(turn2Leader)} dẫn ${turn2Leader?.turn2_pts || 0}đ, ${hlvName(turn2Runner)} bám ${turn2Runner?.turn2_pts || 0}đ — cúp chưa dám đặt bàn ăn mừng!`
      ];
    }

    function syncBanterTickerPause() {
      const root = document.getElementById('live-banter-strip');
      if (!root) return;
      const paused = document.hidden || root.matches(':hover') || root.contains(document.activeElement);
      const wasPaused = root.classList.contains('is-paused');
      root.classList.toggle('is-paused', paused);
      if (paused && !wasPaused && banterTickerTimer) {
        clearTimeout(banterTickerTimer);
        banterTickerTimer = null;
        banterTickerRemainingMs = Math.max(0, banterTickerDueAt - Date.now());
      } else if (!paused && wasPaused && !banterTickerTimer && banterTickerLines.length) {
        scheduleBanterTickerAdvance(banterTickerRemainingMs, false);
      }
    }

    function scheduleBanterTickerAdvance(delayMs, resetProgress = true) {
      const root = document.getElementById('live-banter-strip');
      const progress = document.getElementById('live-banter-progress');
      if (banterTickerTimer) clearTimeout(banterTickerTimer);
      banterTickerRemainingMs = delayMs;
      if (resetProgress && progress) {
        progress.style.setProperty('--ticker-duration', `${delayMs}ms`);
        progress.classList.remove('is-running');
        void progress.offsetWidth;
        progress.classList.add('is-running');
      }
      if (!root || root.classList.contains('is-paused')) return;
      banterTickerDueAt = Date.now() + delayMs;
      banterTickerTimer = setTimeout(() => {
        banterTickerTimer = null;
        banterTickerIndex = (banterTickerIndex + 1) % banterTickerLines.length;
        showBanterTickerLine(banterTickerIndex);
      }, delayMs);
    }

    function showBanterTickerLine(index) {
      const root = document.getElementById('live-banter-strip');
      const viewport = document.getElementById('live-banter-viewport');
      const message = document.getElementById('live-banter-ticker');
      const counter = document.getElementById('live-banter-counter');
      if (!root || !viewport || !message || !banterTickerLines.length) return;

      message.classList.remove('is-visible', 'is-scrolling');
      message.style.removeProperty('--ticker-offset');
      message.style.removeProperty('--ticker-scroll-duration');
      message.textContent = banterTickerLines[index];
      message.title = banterTickerLines[index];
      if (counter) counter.textContent = `${String(index + 1).padStart(2, '0')} / ${String(banterTickerLines.length).padStart(2, '0')}`;
      void message.offsetWidth;

      const overflow = Math.max(0, message.scrollWidth - viewport.clientWidth);
      const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      const scrollMs = !reducedMotion && overflow > 8 ? Math.ceil((overflow / 34) * 1000) : 0;
      if (scrollMs) {
        message.style.setProperty('--ticker-offset', `${-overflow}px`);
        message.style.setProperty('--ticker-scroll-duration', `${scrollMs}ms`);
        message.classList.add('is-scrolling');
      } else {
        message.classList.add('is-visible');
      }
      scheduleBanterTickerAdvance(Math.max(12000, scrollMs + 4500));
    }

    function startBanterTicker() {
      const root = document.getElementById('live-banter-strip');
      banterTickerLines = getBanterLines();
      banterTickerIndex = 0;
      if (banterTickerTimer) clearTimeout(banterTickerTimer);
      banterTickerTimer = null;
      if (!root || !banterTickerLines.length) return;

      if (!root.dataset.pauseEventsBound) {
        root.addEventListener('pointerenter', syncBanterTickerPause);
        root.addEventListener('pointerleave', syncBanterTickerPause);
        root.addEventListener('focusin', syncBanterTickerPause);
        root.addEventListener('focusout', () => requestAnimationFrame(syncBanterTickerPause));
        document.addEventListener('visibilitychange', syncBanterTickerPause);
        window.addEventListener('resize', () => {
          cancelAnimationFrame(banterTickerResizeFrame);
          banterTickerResizeFrame = requestAnimationFrame(() => showBanterTickerLine(banterTickerIndex));
        }, { passive: true });
        root.dataset.pauseEventsBound = 'true';
      }
      syncBanterTickerPause();
      showBanterTickerLine(banterTickerIndex);
    }

    function renderGwReplay(gwNum) {
      if (!DATA || (!DATA.gw_points_progression && !DATA.points_progression)) return;
      selectedReplayGw = gwNum;
      const maxGw = DATA.current_gw || 10;
      const lblInit = document.getElementById('gw-replay-label');
      if (lblInit && !gwReplayTimer) lblInit.textContent = `Tua GW1 → ${maxGw}`;
      const pillsEl = document.getElementById('gw-replay-pills');
      if (pillsEl) {
        pillsEl.innerHTML = Array.from({ length: maxGw }, (_, i) => {
          const g = i + 1;
          const active = g === gwNum;
          return `<button onclick="stopGwReplayAuto(); renderGwReplay(${g})" class="px-2.5 py-1 rounded-lg text-[10px] font-mono-numbers font-extrabold border transition ${active ? 'bg-emerald-500 text-slate-950 border-emerald-300 shadow-md shadow-emerald-500/30' : 'bg-slate-950 text-slate-400 border-slate-800 hover:text-white'}">GW${g}</button>`;
        }).join('');
      }

      const gwIdx = gwNum - 1;
      const rawEntries = DATA.league_124.map((s, teamIdx) => {
        const cumArr = (DATA.points_progression && DATA.points_progression[s.team]) ? DATA.points_progression[s.team] : [];
        const cumPts = cumArr[gwIdx] || 0;
        const pts = (DATA.gw_points_progression && DATA.gw_points_progression[s.team])
          ? (DATA.gw_points_progression[s.team][gwIdx] || 0)
          : (gwIdx > 0 ? (cumPts - (cumArr[gwIdx - 1] || 0)) : cumPts);
        return { team: s.team, hlv: getHlvLabel(s.team, s.manager), teamIdx, pts, cumPts, color: TEAM_COLOR_MAP[s.team] || '#94a3b8' };
      });
      const byCum = [...rawEntries].sort((a, b) => (b.cumPts - a.cumPts) || (a.teamIdx - b.teamIdx));
      const rankAtGwMap = {};
      byCum.forEach((item, idx) => { rankAtGwMap[item.team] = idx + 1; });

      const entries = rawEntries.map(e => ({ ...e, rnk: rankAtGwMap[e.team] || '-' })).sort((a, b) => (b.pts - a.pts) || (a.rnk - b.rnk));

      const mvp = entries[0];
      const worst = entries[entries.length - 1];
      const maxPts = Math.max(...entries.map(x => x.pts), 1);

      const hlEl = document.getElementById('gw-replay-highlights');
      if (hlEl && mvp && worst) {
        hlEl.innerHTML = `
          <div class="p-2.5 rounded-xl bg-emerald-950/25 border border-emerald-500/40 flex items-center justify-between">
            <div>
              <span class="text-[9px] font-black uppercase text-emerald-400 block">👑 Vua Vòng GW${gwNum}</span>
              <b class="text-xs text-white">${formatLeagueTeamName(mvp.team)}</b> <span class="text-[10px] text-slate-300 font-semibold">(${mvp.hlv})</span>
            </div>
            <span class="text-sm font-black font-mono-numbers text-emerald-300">${mvp.pts}đ</span>
          </div>
          <div class="p-2.5 rounded-xl bg-rose-950/25 border border-rose-500/40 flex items-center justify-between">
            <div>
              <span class="text-[9px] font-black uppercase text-rose-400 block">🧊 Đóng Băng GW${gwNum}</span>
              <b class="text-xs text-white">${formatLeagueTeamName(worst.team)}</b> <span class="text-[10px] text-slate-300 font-semibold">(${worst.hlv})</span>
            </div>
            <span class="text-sm font-black font-mono-numbers text-rose-300">${worst.pts}đ</span>
          </div>
        `;
      }

      const barsEl = document.getElementById('gw-replay-bars');
      if (barsEl) {
        barsEl.innerHTML = entries.map((e, idx) => {
          const w = Math.max(14, Math.round((e.pts / maxPts) * 100));
          return `
            <div onclick="focusSpotlightTeam('${e.team}', false)" class="cursor-pointer group">
              <div class="flex justify-between items-center text-[11px] mb-0.5 gap-2">
                <span class="font-bold text-white group-hover:text-cyan-300 transition truncate">${idx === 0 ? '🔥 ' : ''}${formatLeagueTeamName(e.team)} <span class="text-slate-300 font-semibold">(${e.hlv})</span> <span class="text-[10px] text-slate-400 font-semibold">• #${e.rnk} • Tổng ${e.cumPts}đ</span></span>
                <span class="font-mono-numbers font-extrabold text-white shrink-0">${e.pts}đ</span>
              </div>
              <div class="w-full bg-slate-900 rounded-full h-2 overflow-hidden border border-slate-800/80">
                <div class="h-full rounded-full transition-all duration-500" style="width:${w}%; background-color:${e.color}; box-shadow: 0 0 10px ${e.color}"></div>
              </div>
            </div>
          `;
        }).join('');
      }
    }

    function stopGwReplayAuto() {
      if (gwReplayTimer) {
        clearInterval(gwReplayTimer);
        gwReplayTimer = null;
      }
      const icon = document.getElementById('gw-replay-icon');
      const lbl = document.getElementById('gw-replay-label');
      if (icon) icon.className = 'fa-solid fa-play';
      if (lbl) lbl.textContent = `Tua GW1 → ${DATA?.current_gw || 10}`;
    }

    function toggleGwReplayAuto() {
      if (gwReplayTimer) {
        stopGwReplayAuto();
        return;
      }
      const maxGw = DATA?.current_gw || 10;
      let cur = 1;
      renderGwReplay(cur);
      const icon = document.getElementById('gw-replay-icon');
      const lbl = document.getElementById('gw-replay-label');
      if (icon) icon.className = 'fa-solid fa-pause';
      if (lbl) lbl.textContent = 'Đang Tua...';
      gwReplayTimer = setInterval(() => {
        cur++;
        if (cur > maxGw) {
          stopGwReplayAuto();
          return;
        }
        renderGwReplay(cur);
      }, 1100);
    }

    function renderPainGloryTable() {
      const tbody = document.getElementById('pain-glory-tbody');
      const insightEl = document.getElementById('pain-glory-insight');
      if (!tbody || !DATA) return;

      const maxBench = Math.max(...DATA.league_124.map(x => x.bench_wasted || 0));
      const maxHit = Math.max(...DATA.league_124.map(x => x.total_hits || 0));

      tbody.innerHTML = DATA.league_124.map(s => {
        const col = TEAM_COLOR_MAP[s.team] || '#94a3b8';
        const hlv = getHlvLabel(s.team, s.manager);
        const isBenchKing = s.bench_wasted === maxBench;
        const isHitKing = s.total_hits === maxHit && maxHit > 0;
        return `
          <tr onclick="focusSpotlightTeam('${s.team}', true)" class="hover:bg-slate-800/40 cursor-pointer transition">
            <td class="p-2 whitespace-nowrap">
              <div class="flex items-center gap-1.5 font-extrabold text-white">
                <span class="w-2 h-2 rounded-full shrink-0" style="background-color:${col}"></span><span>${formatLeagueTeamName(s.team)}</span><span class="text-[11px] font-semibold text-slate-400">(${hlv})</span>
              </div>
              <span class="text-[10px] text-slate-400 pl-3.5">Giá trị đội hình: <b class="text-amber-300 font-mono-numbers">£${s.team_value}m</b></span>
            </td>
            <td class="p-2 text-center font-mono-numbers whitespace-nowrap">
              <span class="px-2 py-0.5 rounded bg-emerald-950/70 text-emerald-300 border border-emerald-500/30 font-bold text-[10px] inline-block">${s.best_gw}đ (GW${s.best_gw_num})</span>
            </td>
            <td class="p-2 text-center font-mono-numbers whitespace-nowrap">
              <span class="px-2 py-0.5 rounded bg-rose-950/70 text-rose-300 border border-rose-500/30 font-bold text-[10px] inline-block">${s.worst_gw}đ (GW${s.worst_gw_num})</span>
            </td>
            <td class="p-2 text-right font-mono-numbers font-black whitespace-nowrap ${isBenchKing ? 'text-purple-300' : 'text-slate-200'}">
              ${isBenchKing ? '🪑 ' : ''}${s.bench_wasted}đ
            </td>
            <td class="p-2 text-right font-mono-numbers font-bold whitespace-nowrap ${isHitKing ? 'text-amber-400' : (s.total_hits > 0 ? 'text-rose-400' : 'text-emerald-400')}">
              ${s.total_hits > 0 ? '-' + s.total_hits + 'đ' : '0đ'}
            </td>
          </tr>
        `;
      }).join('');

      if (insightEl) {
        const totalBenchAll = DATA.league_124.reduce((a, b) => a + (b.bench_wasted || 0), 0);
        const totalHitsAll = DATA.league_124.reduce((a, b) => a + (b.total_hits || 0), 0);
        insightEl.innerHTML = `💡 <b>Tổng kết điểm số bị bỏ lỡ (GW1–GW${DATA.current_gw}):</b> ${DATA.league_124.length} HLV đã để quên tổng cộng <b class="text-purple-300 font-mono-numbers">${totalBenchAll} điểm</b> trên ghế dự bị và đầu tư <b class="text-amber-400 font-mono-numbers">-${totalHitsAll} điểm</b> phí chuyển nhượng (-Hit)!`;
      }
    }

    function populateClashManagers() {
      const sA = document.getElementById('clash-manager-a');
      const sB = document.getElementById('clash-manager-b');
      if (!sA || !sB || !DATA) return;
      const opts = DATA.league_124.map((s, idx) => `<option value="${s.team}">${formatLeagueTeamName(s.team)} (${getHlvLabel(s.team, s.manager)}) — #${idx + 1}</option>`).join('');
      sA.innerHTML = opts;
      sB.innerHTML = opts;
      if (DATA.league_124.length >= 2) {
        sA.value = DATA.league_124[1].team; // Cận VIP
        sB.value = DATA.league_124[0].team; // Bao Bui
      }
    }

    function renderSquadClash() {
      if (!DATA || !DATA.league_124_squads) return;
      const teamA = document.getElementById('clash-manager-a')?.value || DATA.league_124[1]?.team;
      const teamB = document.getElementById('clash-manager-b')?.value || DATA.league_124[0]?.team;
      const sqA = DATA.league_124_squads[teamA];
      const sqB = DATA.league_124_squads[teamB];
      if (!sqA || !sqB) return;

      const flattenStarters = (sq) => [...(sq.starting.GKP || []), ...(sq.starting.DEF || []), ...(sq.starting.MID || []), ...(sq.starting.FWD || [])];
      const startA = flattenStarters(sqA);
      const startB = flattenStarters(sqB);

      const idsA = new Set(startA.map(p => p.id));
      const idsB = new Set(startB.map(p => p.id));

      const diffA = startA.filter(p => !idsB.has(p.id)).sort((a, b) => (b.eff_gw_pts ?? b.gw_pts) - (a.eff_gw_pts ?? a.gw_pts));
      const diffB = startB.filter(p => !idsA.has(p.id)).sort((a, b) => (b.eff_gw_pts ?? b.gw_pts) - (a.eff_gw_pts ?? a.gw_pts));
      const shared = startA.filter(p => idsB.has(p.id)).map(pA => {
        const pB = startB.find(x => x.id === pA.id);
        return { ...pA, capA: pA.is_captain, capB: pB?.is_captain };
      });

      const sumEff = (arr) => arr.reduce((s, p) => s + (p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts), 0);
      const ptsDiffA = sumEff(diffA);
      const ptsDiffB = sumEff(diffB);
      const swing = ptsDiffA - ptsDiffB;

      document.getElementById('clash-col-a-title').textContent = `🔥 Hàng Độc ${teamA} (${diffA.length} cầu thủ • ${ptsDiffA}đ)`;
      document.getElementById('clash-col-shared-title').textContent = `🤝 Trùng Máu (${shared.length}/11 vị trí)`;
      document.getElementById('clash-col-b-title').textContent = `⚡ Hàng Độc ${teamB} (${diffB.length} cầu thủ • ${ptsDiffB}đ)`;

      const bannerEl = document.getElementById('clash-summary-banner');
      if (bannerEl) {
        const capA = startA.find(x => x.is_captain);
        const capB = startB.find(x => x.is_captain);
        const swingBadge = swing > 0
          ? `<span class="text-cyan-300 font-black"> Hàng độc ${teamA} gác +${swing}đ</span>`
          : (swing < 0 ? `<span class="text-amber-300 font-black"> Hàng độc ${teamB} gác +${Math.abs(swing)}đ</span>` : `<span class="text-emerald-300 font-black">Hàng độc 2 bên hòa điểm!</span>`);
        bannerEl.innerHTML = `
          <div class="flex flex-wrap items-center justify-between gap-2">
            <span>⚔️ <b>Độ giống nhau:</b> Trùng <b>${shared.length}/11</b> vị trí đá chính (${Math.round((shared.length/11)*100)}%) • ${swingBadge}</span>
            <span class="font-mono-numbers text-[11px] text-slate-300">Cap: <b class="text-cyan-300">${capA ? capA.name + ' (' + capA.eff_gw_pts + 'đ)' : '-'}</b> vs <b class="text-amber-300">${capB ? capB.name + ' (' + capB.eff_gw_pts + 'đ)' : '-'}</b></span>
          </div>
        `;
      }

      const itemHtml = (p, accent) => {
        const pts = p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts;
        return `
          <div class="p-2 rounded-lg bg-slate-900/90 border border-slate-800 flex items-center justify-between">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${p.name} ${p.is_captain ? '<span class="text-amber-400 font-black">(C)</span>' : ''}</p>
              <p class="text-[10px] text-slate-400">${p.pos} • ${p.team} • £${p.cost}m</p>
            </div>
            <span class="font-mono-numbers font-black ${pts >= 6 ? accent : 'text-slate-300'}">${pts}đ</span>
          </div>
        `;
      };

      document.getElementById('clash-diff-a').innerHTML = diffA.length ? diffA.map(p => itemHtml(p, 'text-cyan-300')).join('') : '<p class="text-slate-500 italic">Không có hàng khác biệt</p>';
      document.getElementById('clash-diff-b').innerHTML = diffB.length ? diffB.map(p => itemHtml(p, 'text-amber-300')).join('') : '<p class="text-slate-500 italic">Không có hàng khác biệt</p>';
      document.getElementById('clash-shared').innerHTML = shared.length ? shared.map(p => `
        <div class="p-2 rounded-lg bg-slate-900/60 border border-slate-800/80 flex items-center justify-between">
          <div class="min-w-0">
            <p class="font-bold text-slate-200 truncate">${p.name} ${p.capA ? '<span class="text-cyan-400">(C-' + teamA + ')</span>' : ''} ${p.capB ? '<span class="text-amber-400">(C-' + teamB + ')</span>' : ''}</p>
            <p class="text-[10px] text-slate-500">${p.pos} • ${p.team}</p>
          </div>
          <span class="font-mono-numbers font-bold text-slate-300">${p.gw_pts}đ</span>
        </div>
      `).join('') : '<p class="text-slate-500 italic">Không trùng cầu thủ nào</p>';
    }

    function renderLeagueOwnershipMeta() {
      if (!DATA || !DATA.league_124_squads) return;
      const playerMap = {};
      const capChoices = [];

      DATA.league_124.forEach(s => {
        const sq = DATA.league_124_squads[s.team];
        if (!sq) return;
        const starters = [...(sq.starting.GKP || []), ...(sq.starting.DEF || []), ...(sq.starting.MID || []), ...(sq.starting.FWD || [])];
        const all15 = [...starters, ...(sq.bench || [])];
        starters.forEach(p => {
          if (p.is_captain) capChoices.push({ managerTeam: s.team, name: p.name, club: p.team, effPts: p.eff_gw_pts ?? (p.gw_pts * 2) });
        });
        all15.forEach(p => {
          if (!playerMap[p.id]) {
            playerMap[p.id] = { id: p.id, name: p.name, club: p.team, pos: p.pos, pts: p.pts, gw_pts: p.gw_pts, cost: p.cost, owners: [] };
          }
          playerMap[p.id].owners.push(s.team);
        });
      });

      const totalMgrs = DATA.league_124.length;
      const allPlayers = Object.values(playerMap);
      const templates = allPlayers.filter(p => p.owners.length >= Math.ceil(totalMgrs / 2)).sort((a, b) => b.owners.length - a.owners.length || b.pts - a.pts);
      const diffs = allPlayers.filter(p => p.owners.length <= 2 && p.pts >= 42).sort((a, b) => b.pts - a.pts).slice(0, 8);

      const capEl = document.getElementById('league-meta-captains');
      if (capEl) {
        capEl.innerHTML = `
          <p class="text-[10px] font-black uppercase tracking-wider text-amber-400"><i class="fa-solid fa-crown mr-1"></i>Lựa Chọn Băng Captain GW10 Của ${totalMgrs} HLV</p>
          <div class="flex flex-wrap gap-1.5">
            ${capChoices.map(c => `<span class="px-2 py-0.5 rounded-lg bg-slate-900 border border-amber-500/30 text-[10px]"><b>${teamWithManager(c.managerTeam)}:</b> <span class="text-amber-300 font-bold">${c.name}</span> <span class="font-mono-numbers text-emerald-400">(${c.effPts}đ)</span></span>`).join('')}
          </div>
        `;
      }

      const tplEl = document.getElementById('league-meta-template');
      if (tplEl) {
        tplEl.innerHTML = templates.map(p => `
          <div class="p-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${p.name} <span class="text-[10px] text-cyan-400">(${p.club} • ${p.pts}đ mùa)</span></p>
              <p class="text-[10px] text-slate-400 truncate">Sở hữu: ${p.owners.map(o => teamWithManager(o)).join(', ')}</p>
            </div>
            <span class="px-2 py-0.5 rounded-full bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-mono-numbers font-black text-[10px] shrink-0">${p.owners.length}/${totalMgrs} HLV</span>
          </div>
        `).join('');
      }

      const diffEl = document.getElementById('league-meta-diffs');
      if (diffEl) {
        diffEl.innerHTML = diffs.map(p => `
          <div class="p-2 rounded-xl bg-slate-950/80 border border-slate-800 flex items-center justify-between gap-2">
            <div class="min-w-0">
              <p class="font-bold text-white truncate">${p.name} <span class="text-[10px] text-rose-400">(${p.club} • £${p.cost}m)</span></p>
              <p class="text-[10px] text-slate-400 truncate">Hàng riêng của: <b class="text-amber-300">${p.owners.map(o => teamWithManager(o)).join(', ')}</b></p>
            </div>
            <span class="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-300 border border-rose-500/40 font-mono-numbers font-black text-[10px] shrink-0">${p.pts}đ (${p.owners.length}/${totalMgrs})</span>
          </div>
        `).join('');
      }
    }

    function getStageInfo(gw) {
      if (gw <= 10) return { num: 1, start: 1, end: 10, phase: 'Phase 1', chipEnd: 19 };
      if (gw <= 19) return { num: 2, start: 11, end: 19, phase: 'Phase 1', chipEnd: 19 };
      if (gw <= 29) return { num: 3, start: 20, end: 29, phase: 'Phase 2', chipEnd: 38 };
      return { num: 4, start: 30, end: 38, phase: 'Phase 2', chipEnd: 38 };
    }

    function startCountdown() {
      if (countdownInterval) clearInterval(countdownInterval);
      const gw = DATA.current_gw || 11;
      const nextGw = DATA.next_gw || (gw + 1);
      const stg = getStageInfo(gw);
      const targetDate = new Date(DATA.next_deadline || '2026-12-05T11:00:00Z');
      const targetTime = targetDate.getTime();

      // Tự động cập nhật tiêu đề Chặng & nhãn Deadline theo dữ liệu live
      const elTitle = document.getElementById('banner-stage-title');
      const elBadge = document.getElementById('banner-stage-badge');
      const elDesc = document.getElementById('banner-stage-desc');
      const elDl = document.getElementById('banner-deadline-label');
      if (elTitle) elTitle.textContent = `CHẶNG ${stg.num} (TURN ${stg.num}: GW${stg.start} – GW${stg.end}) • ĐANG Ở VÒNG GW${gw}`;
      if (elBadge) elBadge.textContent = `LIVE GW${gw}`;
      if (elDesc) elDesc.textContent = `Còn ${Math.max(0, stg.end - gw)} vòng kết thúc Chặng ${stg.num}. Hạn chót xả hết 4 Chip ${stg.phase} trước Deadline GW${stg.chipEnd}!`;
      if (elDl && !isNaN(targetTime)) {
        const dd = String(targetDate.getDate()).padStart(2, '0');
        const mm = String(targetDate.getMonth() + 1).padStart(2, '0');
        elDl.textContent = `Deadline GW${nextGw} (${dd}/${mm})`;
      }

      const update = () => {
        const now = Date.now();
        const diff = targetTime - now;
        const el = document.getElementById('gw-countdown');
        if (!el) return;
        if (diff <= 0) {
          el.textContent = "ĐANG THI ĐẤU LIVE!";
          return;
        }
        const d = Math.floor(diff / (1000 * 60 * 60 * 24));
        const h = Math.floor((diff / (1000 * 60 * 60)) % 24);
        const m = Math.floor((diff / (1000 * 60)) % 60);
        const s = Math.floor((diff / 1000) % 60);
        el.textContent = `${String(d).padStart(2,'0')}d : ${String(h).padStart(2,'0')}h : ${String(m).padStart(2,'0')}m : ${String(s).padStart(2,'0')}s`;
      };
      update();
      countdownInterval = setInterval(update, 1000);
    }

    function renderTurn1Awards() {
      if (!DATA.turn1_awards) return;
      const a = DATA.turn1_awards;
      const card = (icon, title, subtitle, item, color) => {
        const labelTeam = teamWithManager(item.team);
        return `
          <div class="vip-card rounded-2xl p-3 border border-slate-800 flex items-center gap-3">
            <div class="w-10 h-10 rounded-xl ${color} flex items-center justify-center text-base shrink-0">${icon}</div>
            <div class="min-w-0">
              <p class="text-[9px] font-bold uppercase tracking-wider text-slate-400 truncate">${title}</p>
              <p class="text-xs font-black text-white truncate" title="${labelTeam} ${item.val}">${labelTeam} <span class="text-amber-400 font-mono-numbers">${item.val}</span></p>
              <p class="text-[10px] text-slate-400 truncate">${subtitle}</p>
            </div>
          </div>
        `;
      };
      const worstCard = a.worst_gw ? card('🧊', 'Vòng Đấu Quên Mang Giày', 'Cú sẩy chân khó lường', a.worst_gw, 'bg-rose-500/20 text-rose-400 border border-rose-500/30') : '';
      document.getElementById('turn1-awards-container').innerHTML =
        card('🎯', 'Tuyển Trạch Viên Cao Thủ', 'Kỷ lục nổ to nhất 1 vòng', a.best_gw, 'bg-blue-500/20 text-blue-400 border border-blue-500/40') +
        worstCard +
        card('🪑', 'Kho Báu Ghế Dự Bị', 'Giấu bài hơi kỹ trên ghế sub', a.bench_king, 'bg-purple-500/20 text-purple-400 border border-purple-500/30') +
        card('💸', 'Chuyên Gia Đi Chợ (-Hit)', 'Đam mê mua sắm bất chấp', a.hit_king, 'bg-amber-500/20 text-amber-400 border border-amber-500/30');
    }

    const MANAGER_PORTRAITS = {
      'Ninh SS': 'manager-ninh-premium.jpg',
      'Cận VIP': 'manager-tit-navy-closeup.jpg',
      'Bao Bui': 'manager-bao-premium.jpg',
      'Ngocdao': 'manager-ngoc-premium.jpg',
      'SNAL': 'manager-cuong-premium.jpg',
      'XOẠC-UNITED': 'manager-te-premium.jpg',
      'FC K': 'manager-iken-premium-zoom.jpg'
    };

    function renderManagerShowcase() {
      const container = document.getElementById('manager-showcase-content');
      if (!container || !Array.isArray(DATA?.league_124)) return;
      const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
      const teamOrder = ['Ninh SS', 'Cận VIP', 'Bao Bui', 'Ngocdao', 'SNAL', 'XOẠC-UNITED', 'FC K'];
      const featuredTeams = [
        { team: 'Ninh SS', image: 'manager-ninh-feature.webp' },
        { team: 'XOẠC-UNITED', image: 'manager-ngoc-feature-v19.webp' }
      ];
      const featured = featuredTeams.map((profile, index) => {
        const entry = DATA.league_124.find(item => item.team === profile.team);
        if (!entry) return '';
        const manager = getHlvLabel(entry.team, entry.manager);
        return `<figure class="manager-showcase__feature-card ${index === 1 ? 'manager-showcase__feature-card--right' : ''}">
          <img class="manager-showcase__feature" src="./assets/league/${profile.image}" alt="${esc(manager)} — ${esc(formatLeagueTeamName(profile.team))}" width="300" height="340" loading="lazy" decoding="async">
        </figure>`;
      });
      const cards = teamOrder.map(team => DATA.league_124.find(entry => entry.team === team)).filter(Boolean).map(entry => {
        const image = MANAGER_PORTRAITS[entry.team];
        const manager = getHlvLabel(entry.team, entry.manager);
        return `<div class="manager-showcase__person" title="${esc(formatLeagueTeamName(entry.team))} — ${esc(manager)}">
          <img class="manager-showcase__avatar" src="./assets/league/${image}" alt="${esc(manager)}" width="72" height="72" loading="lazy" decoding="async">
          <span class="manager-showcase__coach-name">${esc(manager)}</span>
        </div>`;
      }).join('');
      container.innerHTML = `<div class="manager-showcase__floodlight manager-showcase__floodlight--left" aria-hidden="true"></div>
      <div class="manager-showcase__floodlight manager-showcase__floodlight--right" aria-hidden="true"></div>
      <div class="manager-showcase__top">
        ${featured[0]}
        <div class="manager-showcase__center">
          <p class="text-[9px] sm:text-[11px] font-black uppercase tracking-[0.3em] text-cyan-200">Vietnam Fantasy Premier League</p>
          <h2 class="manager-showcase__title mt-1 font-black uppercase text-white">124 <span class="text-gold-gradient">NAT FANTASY</span></h2>
          <p class="manager-showcase__tagline mt-1 text-[8px] sm:text-[11px] font-bold uppercase tracking-[0.17em] sm:tracking-[0.28em] text-slate-200">7 HLV <span class="text-amber-300">•</span> 1 Giải Đấu <span class="text-amber-300">•</span> 1 Nhà Vô Địch</p>
          <img class="manager-showcase__trophy" src="./assets/league/manager-showcase-trophy.webp" alt="Cúp vô địch Fantasy Premier League" width="100" height="125" loading="eager" decoding="async" fetchpriority="high">
        </div>
        ${featured[1]}
      </div>
      <div class="manager-showcase__roster">
        <div class="manager-showcase__avatars" aria-label="Ảnh đại diện 7 đội trong giải">${cards}</div>
      </div>`;
    }

    function renderHeroCards() {
      const l124 = DATA.league_124;
      const gw = DATA.current_gw || 11;
      const stg = getStageInfo(gw);
      const leader = l124[0];
      const runnerUp = l124[1];
      const diamondSponsors = getSeasonDiamondSponsors();
      const diamondScore = diamondSponsors[0]?.seasonScore;
      const diamondNames = diamondSponsors.map(item => getHlvLabel(item.team, item.manager)).join(' • ');
      const runnerUpGap = runnerUp.gap_leader === 0 ? 'Đồng điểm top 1' : `Kém ${Math.abs(runnerUp.gap_leader)}đ`;
      const t2Sorted = [...l124].sort((a, b) => (b.turn2_pts || 0) - (a.turn2_pts || 0));
      const t2Leader = t2Sorted[0];

      document.getElementById('hero-cards-container').innerHTML = `
        <div class="vip-card rounded-2xl p-4 relative overflow-hidden">
          <div class="absolute -right-2 -bottom-2 opacity-10 text-5xl text-cyan-400"><i class="fa-solid fa-flag-checkered"></i></div>
          <p class="text-[10px] font-bold uppercase tracking-wider text-slate-400">Chặng ${stg.num} (GW${stg.start}–GW${stg.end})</p>
          <p class="text-2xl font-black text-emerald-400 mt-1">VÒNG GW${gw}</p>
          <span class="text-[11px] text-slate-400 font-mono-numbers">Đỉnh Chặng ${stg.num}: ${t2Leader ? formatLeagueTeamName(t2Leader.team) + ' (' + t2Leader.turn2_pts + 'đ)' : '-'}</span>
        </div>
        <div class="vip-card rounded-2xl p-4 vip-gold-glow relative overflow-hidden">
          <div class="absolute -right-2 -bottom-2 opacity-10 text-5xl text-amber-400"><i class="fa-solid fa-crown"></i></div>
          <p class="text-[10px] font-bold uppercase tracking-wider text-amber-400">Dẫn Đầu Toàn Mùa</p>
          <p class="text-xl sm:text-2xl font-black text-gold-gradient mt-1 truncate">${formatLeagueTeamName(leader.team)} <span class="text-xs font-bold text-amber-200/90">(${getHlvLabel(leader.team, leader.manager)})</span></p>
          <span class="text-[11px] text-amber-300 font-mono-numbers">${leader.total} điểm (GW${gw}: ${leader.gw_pts}đ)</span>
        </div>
        <div class="vip-card rounded-2xl p-4 vip-cyan-glow relative overflow-hidden">
          <div class="absolute -right-2 -bottom-2 opacity-10 text-5xl text-cyan-400"><i class="fa-solid fa-shield"></i></div>
          <p class="text-[10px] font-bold uppercase tracking-wider text-cyan-400">Á Quân Toàn Mùa</p>
          <p class="text-xl sm:text-2xl font-black text-cyan-gradient mt-1 truncate">${formatLeagueTeamName(runnerUp.team)} <span class="text-xs font-bold text-cyan-200/90">(${getHlvLabel(runnerUp.team, runnerUp.manager)})</span></p>
          <span class="text-[11px] text-cyan-300 font-mono-numbers">${runnerUp.total} điểm (${runnerUpGap})</span>
        </div>
        <div class="vip-card rounded-2xl p-4 vip-cyan-glow relative overflow-hidden cursor-pointer" onclick="openDiamondSponsorModal()" title="Xem HLV có tổng điểm thấp nhất mùa">
          <div class="absolute -right-2 -bottom-2 opacity-10 text-5xl text-cyan-300"><i class="fa-solid fa-gem"></i></div>
          <div class="flex justify-between items-start">
            <p class="text-[10px] font-bold uppercase tracking-wider text-cyan-300">Nhà tài trợ kim cương · Cuối bảng</p>
            <i class="fa-solid fa-circle-info text-cyan-300 text-xs"></i>
          </div>
          <p class="text-2xl font-black text-gold-gradient mt-1">${diamondScore ?? '—'} <span class="text-sm">đ mùa</span></p>
          <span class="block truncate text-[11px] text-cyan-200 font-medium" title="${diamondNames}">${diamondSponsors.length} HLV · ${diamondNames || 'Chưa có dữ liệu'}</span>
        </div>
      `;
    }

    let standingsSortMode = 'turn2';

    function setStandingsSort(mode) {
      if (!['turn2', 'total', 'turn1'].includes(mode)) return;
      standingsSortMode = mode;
      ['turn2', 'total', 'turn1'].forEach(m => {
        const btn = document.getElementById('sort-btn-' + m);
        if (!btn) return;
        const active = m === mode;
        btn.className = active
          ? 'px-2.5 py-1 rounded-lg bg-cyan-500/20 text-cyan-300 border border-cyan-400/40 transition'
          : 'px-2.5 py-1 rounded-lg text-slate-400 hover:text-white border border-transparent transition';
      });
      renderLeague124();
    }

    function renderLeague124() {
      const thead = document.getElementById('league-124-thead');
      const tbody = document.getElementById('league-124-tbody');
      if (!thead || !tbody || !Array.isArray(DATA?.league_124)) return;

      const stage2End = Math.min(Math.max(Number(DATA.current_gw) || 11, 11), 19);
      const subtitle = document.getElementById('standings-subtitle');
      const gw = Number(DATA.current_gw);
      const simTitle = document.getElementById('sim-title-gw');
      if (simTitle) {
        const nextGw = Number(DATA.next_gw) || (gw + 1);
        simTitle.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles text-cyan-400"></i> GIẢ LẬP KÈO ĐỐI ĐẦU GW' + nextGw;
      }
      const sortDesc = standingsSortMode === 'turn2'
        ? 'Xếp theo Chặng 2 (GW11–' + stage2End + ')'
        : (standingsSortMode === 'turn1' ? 'Xếp theo Chặng 1 (GW1–10)' : 'Xếp theo tổng mùa');
      if (subtitle) subtitle.textContent = sortDesc + ' · Điểm GW' + gw + ' đã trừ phí chuyển nhượng và đã tính vào tổng.';
      function stageRank(scores, value, firstStage = false) {
        const rank = 1 + scores.filter(n => n > value).length;
        const tied = scores.filter(n => n === value).length > 1;
        const last = rank > 1 && value === Math.min(...scores);
        if (firstStage && last && scores.filter(n => n === value).length === 2) {
          return '<span class="stage-place is-bottom" title="Cùng xếp cuối Chặng 1" aria-label="Tuyệt Đại Song Kiêu, cùng xếp cuối Chặng 1">⚔️ Tuyệt Đại Song Kiêu</span>';
        }
        const label = last ? (tied ? 'Đồng cuối' : 'Cuối bảng') : (tied ? 'Đồng ' : '') + 'Hạng ' + rank;
        return '<span class="stage-place' + (last ? ' is-bottom' : '') + '">' + label + '</span>';
      }
      thead.innerHTML = '<tr>' +
        '<th scope="col">Hạng</th><th scope="col" class="text-left">Đội / HLV</th>' +
        '<th scope="col" class="standings-total-heading">Tổng mùa</th>' +
        '<th scope="col" class="standings-stage-heading text-amber-300">Chặng 1<span class="standings-stage-range">GW1–10 · Đã chốt</span></th>' +
        '<th scope="col" class="standings-stage-heading text-cyan-300">Chặng 2<span class="standings-stage-range">GW11–' + stage2End + (gw >= 19 ? ' · Đã chốt' : ' · Tạm tính') + '</span></th>' +
        '<th scope="col" class="standings-stage-heading text-emerald-300">GW' + gw + '<span class="standings-stage-range">Thực cộng</span></th></tr>';

      const rawLeague = DATA.league_124;
      const getT1 = (item) => Number(DATA.points_progression?.[item.team]?.[9]) || 0;
      const league = [...rawLeague].sort((a, b) => {
        if (standingsSortMode === 'turn2') {
          return (Number(b.turn2_pts) || 0) - (Number(a.turn2_pts) || 0) || (Number(b.total) || 0) - (Number(a.total) || 0);
        }
        if (standingsSortMode === 'turn1') {
          return getT1(b) - getT1(a) || (Number(b.total) || 0) - (Number(a.total) || 0);
        }
        return (Number(b.total) || 0) - (Number(a.total) || 0) || (Number(b.turn2_pts) || 0) - (Number(a.turn2_pts) || 0);
      });
      const lowestSeasonTotal = Math.min(...league.map(item => Number(item.total) || 0));
      const turn1Totals = league.map(item => Number(DATA.points_progression?.[item.team]?.[9]) || 0);
      const turn2Totals = league.map(item => Number(item.turn2_pts) || 0);
      const diamondSponsorTeams = new Set(getSeasonDiamondSponsors().map(item => item.team));
      const stage1BenefactorTeams = new Set(getTurn1Benefactors().map(item => item.team));
      const turn1Leader = Math.max(0, ...turn1Totals);
      const turn2Leader = Math.max(0, ...turn2Totals);

      tbody.innerHTML = league.map((s, idx) => {
        const dispRank = idx + 1;
        const hlv = getHlvLabel(s.team, s.manager);
        const portrait = MANAGER_PORTRAITS[s.team];
        const teamCol = TEAM_COLOR_MAP[s.team] || '#94a3b8';
        const isSpot = spotlightTeam === s.team;
        const isNinh = s.team === 'Ninh SS';
        const turn1Points = Number(DATA.points_progression?.[s.team]?.[9]) || 0;
        const turn2Points = Number(s.turn2_pts) || 0;
        const previous = gw === 1 ? 0 : DATA.points_progression?.[s.team]?.[gw - 2];
        const delta = Number.isFinite(previous) ? s.total - previous : null;
        const change = delta === null ? '—' : (delta > 0 ? '+' : '') + delta;
        const stage1Leader = turn1Points === turn1Leader;
        const stage2Leader = turn2Points === turn2Leader;
        const isDiamondSponsor = diamondSponsorTeams.has(s.team);
        const isStage1Benefactor = stage1BenefactorTeams.has(s.team);
        let rankBadge = '#' + dispRank;
        let rowStyle = 'hover:bg-slate-800/40 cursor-pointer';
        let identityNote = '';

        if (dispRank === 1) {
          rankBadge = '#1';
        } else if (dispRank === 2) {
          rankBadge = '#2';
          rowStyle = 'bg-cyan-950/15 border-l-2 border-cyan-400 hover:bg-cyan-950/30 cursor-pointer';
          if (Number(s.total) === Number(league[0]?.total)) {
            identityNote = '<span class="standings-note standings-note--tie">Đồng điểm dẫn đầu</span>';
          }
        } else if (dispRank === 3) {
          rankBadge = '#3';
        } else if (isDiamondSponsor) {
          rowStyle = 'bg-rose-950/15 hover:bg-rose-950/30 cursor-pointer';
        }

        if (isNinh) {
          const gapBottom = Math.max(0, Number(s.total) - lowestSeasonTotal);
          identityNote = '<button type="button" onclick="event.stopPropagation(); openSamsungModal()" title="Mở hồ sơ Xanh Samsung" class="standings-note standings-note--ninh">Xanh Samsung · +' + gapBottom + 'đ đáy</button>';
        }

        if (isStage1Benefactor) {
          identityNote += (identityNote ? ' ' : '') + '<button type="button" onclick="event.stopPropagation(); openHaoTamModal()" title="Đại diện duy nhất nhóm đồng điểm thấp nhất Chặng 1; HLV bét tổng mùa nhận Kim cương" class="standings-note standings-note--charity">Nhà Hảo Tâm</button>';
        }

        if (isDiamondSponsor) {
          identityNote += (identityNote ? ' ' : '') + '<button type="button" onclick="event.stopPropagation(); openDiamondSponsorModal()" title="Tổng điểm mùa thấp nhất hiện tại" class="standings-note standings-note--diamond">Tài trợ kim cương</button>';
        }

        if (isSpot) {
          rowStyle = 'bg-cyan-500/15 border-l-4 border-cyan-400 ring-1 ring-cyan-400/40 cursor-pointer';
        }

        const focusAction = 'focusSpotlightTeam(&quot;' + s.team + '&quot;, true)';
        return '<tr onclick="' + focusAction + '" title="Bấm để soi đường điểm của ' + s.team + ' (' + hlv + ')" class="' + rowStyle + ' standings-row transition">' +
          '<td class="px-1.5 py-2 text-center font-black whitespace-nowrap ' + (dispRank <= 2 ? 'text-amber-400' : 'text-slate-400') + '">' + rankBadge + '</td>' +
          '<td class="px-1.5 py-2 whitespace-nowrap standings-team-cell">' +
            '<div class="manager-identity">' +
              '<span class="standings-rank-mobile ' + (dispRank <= 2 ? 'is-top-rank' : '') + '" aria-hidden="true">' + rankBadge + '</span>' +
              '<img class="manager-row-avatar" src="./assets/league/' + portrait + '" alt="Ảnh ' + hlv + '" width="32" height="32" loading="lazy" decoding="async">' +
              '<span class="w-1.5 h-1.5 rounded-full shrink-0" aria-hidden="true" style="background-color:' + teamCol + '; box-shadow: 0 0 6px ' + teamCol + '"></span>' +
              '<span class="manager-identity__labels"><span class="manager-identity__team ' + (isNinh ? 'text-blue-300' : 'text-white') + '">' + formatLeagueTeamName(s.team) + '</span><span class="manager-identity__coach">' + hlv + '</span>' + (identityNote ? '<span class="manager-identity__note">' + identityNote + '</span>' : '') + '</span>' +
            '</div>' +
          '</td>' +
          '<td data-column-label="Tổng mùa" class="standings-total-cell px-2 py-2 text-center">' +
            '<span class="standings-total" aria-label="Tổng mùa ' + s.total + ' điểm"><span class="standings-total__value font-mono-numbers">' + s.total + '</span></span>' +
          '</td>' +
          '<td data-stage-label="CHẶNG 1 · GW1–10" class="standings-stage-cell standings-stage-cell--turn1' + (stage1Leader ? ' is-leader' : '') + ' px-2 py-2 text-center" title="Điểm Chặng 1">' +
            '<span class="standings-stage-mobile-label">Chặng 1 · Chốt</span>' +
            '<span class="standings-stage-score font-mono-numbers">' + turn1Points + '</span>' +
            stageRank(turn1Totals, turn1Points, true) +
          '</td>' +
          '<td data-stage-label="CHẶNG 2 · GW11–' + stage2End + '" class="standings-stage-cell standings-stage-cell--turn2' + (stage2Leader ? ' is-leader' : '') + ' px-2 py-2 text-center" title="Điểm Chặng 2">' +
            '<span class="standings-stage-mobile-label">Chặng 2 · GW' + stage2End + '</span>' +
            '<span class="standings-stage-score font-mono-numbers">' + turn2Points + '</span>' +
            stageRank(turn2Totals, turn2Points) +
          '</td>' +
          '<td class="standings-stage-cell text-center font-mono-numbers weekly-gain">' +
            '<span class="standings-stage-mobile-label">GW' + gw + '</span>' +
            '<strong class="' + (delta < 0 ? 'text-rose-300' : 'text-emerald-300') + '">' + change + '</strong>' +
          '</td>' +
        '</tr>';
      }).join('');
    }

    function renderChipMatrix() {
      const tbody = document.getElementById('chip-matrix-tbody');
      if (!tbody) return;
      const chipBadge = (used) => used
        ? '<span class="text-rose-400/80 font-bold text-[10px] whitespace-nowrap"><i class="fa-solid fa-xmark"></i> Hết</span>'
        : '<span class="text-emerald-400 font-bold text-[10px] whitespace-nowrap"><i class="fa-solid fa-check"></i> Còn</span>';

      tbody.innerHTML = DATA.league_124.map(s => {
        const cm = s.chips_map || { wc: false, tc: false, bb: false, fh: false };
        const portrait = MANAGER_PORTRAITS[s.team];
        return `
          <tr class="hover:bg-slate-800/30">
            <td class="p-1.5 text-left whitespace-nowrap">
              <div class="manager-identity manager-identity--compact">
                <img class="manager-row-avatar" src="./assets/league/${portrait}" alt="Ảnh ${getHlvLabel(s.team, s.manager)}" width="28" height="28" loading="lazy" decoding="async">
                <span><span class="block font-bold text-white leading-tight">${formatLeagueTeamName(s.team)}</span><span class="block text-[9px] text-slate-400 leading-tight">${getHlvLabel(s.team, s.manager)}</span></span>
              </div>
            </td>
            <td class="p-1.5">${chipBadge(cm.wc)}</td>
            <td class="p-1.5">${chipBadge(cm.tc)}</td>
            <td class="p-1.5">${chipBadge(cm.bb)}</td>
            <td class="p-1.5">${chipBadge(cm.fh)}</td>
            <td class="p-1.5 text-right font-mono-numbers text-amber-300 font-bold whitespace-nowrap">£${s.team_value}m</td>
          </tr>
        `;
      }).join('');
    }

    function renderLeagueIOC() {
      const tbody = document.getElementById('league-ioc-tbody');
      if (!tbody || !DATA.league_ioc) return;
      tbody.innerHTML = DATA.league_ioc.map((s, idx) => {
        const chipsHtml = (s.chips && s.chips.length > 0)
          ? s.chips.map(c => `<span class="px-1.5 py-0.5 rounded bg-indigo-950/60 text-indigo-300 border border-indigo-700/50 text-[9px] font-mono mr-1">${c}</span>`).join('')
          : '<span class="text-emerald-400 text-[10px] font-bold">Full 4 Chip</span>';
        return `
          <tr class="hover:bg-slate-800/30 transition">
            <td class="p-2.5 text-center font-bold text-slate-400 whitespace-nowrap">#${idx + 1}</td>
            <td class="p-2.5 whitespace-nowrap">
              <div class="font-bold text-white">${formatLeagueTeamName(s.team)} <span class="text-[11px] font-semibold text-slate-400">(${getHlvLabel(s.team, s.manager)})</span></div>
            </td>
            <td class="p-2.5 text-right font-mono-numbers text-slate-300 whitespace-nowrap">${s.gw_pts}</td>
            <td class="p-2.5 text-right font-mono-numbers font-black text-white whitespace-nowrap">${s.total}</td>
            <td class="p-2.5 text-center whitespace-nowrap">${chipsHtml}</td>
          </tr>
        `;
      }).join('');
    }

    const TEAM_COLOR_MAP = {
      'Bao Bui': '#f59e0b',
      'Cận VIP': '#06b6d4',
      'SNAL': '#a855f7',
      'FC K': '#10b981',
      'Ninh SS': '#2563eb', // Xanh Samsung Hoàng Gia
      'Ngocdao': '#f43f5e',
      'XOẠC-UNITED': '#ec4899',
      'HELL_BOY Ψ (☆ ｗ ☆) Ψ': '#f59e0b',
      'Phấn Đào': '#10b981',
      'Pending Moderation': '#a855f7',
      'hoheheho': '#3b82f6',
      "Dương's Team": '#f43f5e'
    };

    // Trạng thái bật/tắt từng người & Spotlight trên 2 biểu đồ
    const chartVisibility = {
      turn: {},
      all: {}
    };
    let spotlightTeam = null;

    // Plugin Broadcast: Vẽ đường gióng dọc Crosshair & hiện số trực tiếp trên từng điểm khi lọc <= 3 người hoặc đang Spotlight
    const broadcastChartPlugin = {
      id: 'broadcastOverlay',
      afterDatasetsDraw(chart, args, pluginOptions) {
        const { ctx, chartArea } = chart;
        if (!chartArea) return;

        // 1. Vẽ đường Crosshair dọc khi hover
        if (chart.tooltip?._active && chart.tooltip._active.length) {
          const activePoint = chart.tooltip._active[0];
          const x = activePoint.element.x;
          ctx.save();
          ctx.beginPath();
          ctx.moveTo(x, chartArea.top);
          ctx.lineTo(x, chartArea.bottom);
          ctx.lineWidth = 1.2;
          ctx.strokeStyle = 'rgba(165, 243, 252, 0.35)';
          ctx.setLineDash([4, 4]);
          ctx.stroke();
          ctx.restore();
        }

        // 2. Vẽ nhãn điểm/hạng trực tiếp trên đỉnh từng nút khi số dòng đang bật <= 3 hoặc có Spotlight
        const visibleCount = chart.data.datasets.filter((_, i) => chart.isDatasetVisible(i)).length;
        if (visibleCount === 0 || (visibleCount > 3 && !spotlightTeam)) return;

        const isRankMode = pluginOptions?.isRank === true;
        ctx.save();
        ctx.font = '700 9.5px "JetBrains Mono", monospace';
        ctx.textAlign = 'center';

        chart.data.datasets.forEach((ds, dsIdx) => {
          if (!chart.isDatasetVisible(dsIdx)) return;
          if (spotlightTeam && ds.label !== spotlightTeam && visibleCount > 2) return;
          const meta = chart.getDatasetMeta(dsIdx);
          meta.data.forEach((pt, i) => {
            const val = ds.data[i];
            if (val === undefined || val === null) return;
            const txt = isRankMode ? `#${val}` : `${val}`;
            const yPos = Math.max(chartArea.top + 10, pt.y - 9);
            const w = ctx.measureText(txt).width + 8;
            ctx.fillStyle = 'rgba(6, 9, 17, 0.88)';
            ctx.beginPath();
            ctx.roundRect(pt.x - w / 2, yPos - 8, w, 13, 4);
            ctx.fill();
            ctx.strokeStyle = ds.borderColor;
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = '#f8fafc';
            ctx.fillText(txt, pt.x, yPos + 1.5);
          });
        });
        ctx.restore();
      }
    };

    function ensureChartVisibilityInit(teams) {
      ['turn', 'all'].forEach(k => {
        teams.forEach(t => {
          if (chartVisibility[k][t] === undefined) chartVisibility[k][t] = true;
        });
      });
    }

    function updateSpotlightBanner() {
      const banner = document.getElementById('chart-spotlight-banner');
      const lbl = document.getElementById('spotlight-team-label');
      const btnPitch = document.getElementById('btn-spotlight-pitch');
      if (!banner || !lbl) return;
      if (btnPitch) {
        if (isVipUnlocked) btnPitch.classList.remove('hidden');
        else btnPitch.classList.add('hidden');
      }
      if (spotlightTeam) {
        const idx = DATA?.league_124?.findIndex(x => x.team === spotlightTeam);
        const obj = idx >= 0 ? DATA.league_124[idx] : null;
        lbl.textContent = obj ? `${formatLeagueTeamName(obj.team)} (${getHlvLabel(obj.team, obj.manager)} • #${idx + 1} • ${obj.total}đ)` : formatLeagueTeamName(spotlightTeam);
        banner.classList.remove('hidden');
      } else {
        banner.classList.add('hidden');
      }
    }

    function toggleChartTeam(chartKey, team) {
      spotlightTeam = null;
      chartVisibility[chartKey][team] = !chartVisibility[chartKey][team];
      updateSpotlightBanner();
      renderLeague124();
      if (chartKey === 'turn') renderTurnChart();
      else renderAllSeasonChart();
    }

    function soloChartTeam(chartKey, team, evt) {
      if (evt) evt.stopPropagation();
      const teams = DATA.league_124.map(s => s.team);
      const onlyThisVisible = teams.every(t => t === team ? chartVisibility[chartKey][t] : !chartVisibility[chartKey][t]);
      if (onlyThisVisible) {
        teams.forEach(t => { chartVisibility[chartKey][t] = true; });
        spotlightTeam = null;
      } else {
        teams.forEach(t => { chartVisibility[chartKey][t] = (t === team); });
        spotlightTeam = team;
      }
      updateSpotlightBanner();
      renderLeague124();
      if (chartKey === 'turn') renderTurnChart();
      else renderAllSeasonChart();
    }

    function focusSpotlightTeam(team, scrollToChart = false) {
      const teams = DATA.league_124.map(s => s.team);
      if (spotlightTeam === team) {
        spotlightTeam = null;
        ['turn', 'all'].forEach(k => teams.forEach(t => { chartVisibility[k][t] = true; }));
      } else {
        spotlightTeam = team;
        ['turn', 'all'].forEach(k => teams.forEach(t => { chartVisibility[k][t] = (t === team); }));
      }
      updateSpotlightBanner();
      renderLeague124();
      renderTurnChart();
      renderAllSeasonChart();
      if (scrollToChart && spotlightTeam) {
        document.getElementById('charts-section-anchor')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
    }

    function resetAllChartsFilter() {
      const teams = DATA.league_124.map(s => s.team);
      spotlightTeam = null;
      ['turn', 'all'].forEach(k => teams.forEach(t => { chartVisibility[k][t] = true; }));
      updateSpotlightBanner();
      renderLeague124();
      renderTurnChart();
      renderAllSeasonChart();
    }

    function openSpotlightSquadOnPitch() {
      if (!spotlightTeam) return;
      const sel = document.getElementById('pitch-squad-selector');
      if (sel) sel.value = spotlightTeam;
      switchTab('pitch');
    }

    function setChartPreset(chartKey, preset) {
      if (!DATA) return;
      const teams = DATA.league_124.map(s => s.team);
      spotlightTeam = null;
      if (preset === 'all') {
        teams.forEach(t => { chartVisibility[chartKey][t] = true; });
      } else if (preset === 'top2') {
        teams.forEach((t, idx) => { chartVisibility[chartKey][t] = (idx < 2); });
      } else if (preset === 'none') {
        teams.forEach(t => { chartVisibility[chartKey][t] = false; });
      }
      updateSpotlightBanner();
      renderLeague124();
      if (chartKey === 'turn') renderTurnChart();
      else renderAllSeasonChart();
    }

    function buildCustomLegend(containerId, teams, chartKey) {
      const container = document.getElementById(containerId);
      if (!container) return;
      ensureChartVisibilityInit(teams);
      container.innerHTML = teams.map((team, idx) => {
        const col = TEAM_COLOR_MAP[team] || '#94a3b8';
        const isVisible = chartVisibility[chartKey][team] !== false;
        const obj = DATA.league_124.find(x => x.team === team);
        const statTag = obj ? `#${idx + 1} • ${obj.total}đ` : '';
        const display = `${formatLeagueTeamName(team)} (${getHlvLabel(team, obj?.manager)})`;
        const activeStyle = isVisible
          ? `background: rgba(15, 23, 42, 0.92); border-color: ${col}88; box-shadow: 0 0 12px -3px ${col}66;`
          : `background: rgba(9, 13, 22, 0.55); border-color: rgba(51, 65, 85, 0.45); opacity: 0.38;`;
        return `
          <div onclick="toggleChartTeam('${chartKey}', '${team}')"
               ondblclick="soloChartTeam('${chartKey}', '${team}', event)"
               style="${activeStyle}"
               title="Bấm để ẩn/hiện dòng của ${display} • Bấm tâm ngắm để soi riêng 1 mình ${display}"
               class="legend-pill inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border text-[10px] font-bold ${isVisible ? 'text-white' : 'text-slate-500 line-through'}">
            <span class="w-2.5 h-2.5 rounded-full shrink-0" style="background-color: ${col}; box-shadow: ${isVisible ? '0 0 8px ' + col : 'none'};"></span>
            <span>${display}</span>
            <span class="text-[9px] font-mono-numbers ${isVisible ? 'text-slate-300' : 'text-slate-600'}">${statTag}</span>
            <button type="button" onclick="soloChartTeam('${chartKey}', '${team}', event)" title="Chỉ hiện riêng đường của ${display}" class="ml-0.5 text-[9px] text-slate-400 hover:text-cyan-300 transition px-0.5">
              <i class="fa-solid fa-crosshairs"></i>
            </button>
          </div>
        `;
      }).join('');
    }

    function renderTurnChart() {
      const ctx = document.getElementById('turnAnalyticsChart').getContext('2d');
      if (turnChart) turnChart.destroy();

      const stage = document.getElementById('turn-chart-stage')?.value || 'turn1';
      const metric = document.getElementById('turn-chart-metric')?.value || 'rank';
      const subEl = document.getElementById('turn-chart-subtitle');

      const teams = DATA.league_124.map(s => s.team);
      ensureChartVisibilityInit(teams);
      buildCustomLegend('turn-chart-legend', teams, 'turn');

      let startIdx = 0;
      let endIdx = Math.min(10, DATA.current_gw);
      if (stage === 'turn2') {
        startIdx = 10;
        endIdx = Math.max(10, DATA.current_gw);
        subEl.textContent = DATA.current_gw >= 11
          ? `Chặng 2 (GW11 – GW${DATA.current_gw}) • Reset từ 0 điểm`
          : 'Chặng 2 (GW11 – GW19) • Dự kiến xuất phát 0 – 0 tại GW11';
      } else {
        subEl.textContent = metric === 'rank'
          ? 'Thứ hạng qua từng vòng trong Chặng 1 (GW1 – GW10)'
          : 'Số điểm ghi được ở từng vòng trong Chặng 1 (GW1 – GW10)';
      }

      const labels = (stage === 'turn2' && DATA.current_gw < 11)
        ? ['GW11 (Start)']
        : Array.from({ length: endIdx - startIdx }, (_, i) => `GW${startIdx + i + 1}`);

      const visibleCount = teams.filter(t => chartVisibility.turn[t] !== false).length;

      // Compute stage-specific cumulative ranks (reset from 0 at startIdx) when metric === 'rank'
      const stageRankMap = {};
      if (metric === 'rank' && !(stage === 'turn2' && DATA.current_gw < 11)) {
        teams.forEach(t => { stageRankMap[t] = []; });
        for (let g = startIdx; g < endIdx; g++) {
          const scored = teams.map(t => {
            const prog = DATA.points_progression?.[t] || [];
            const base = startIdx > 0 ? (prog[startIdx - 1] || 0) : 0;
            const cur = prog[g] || 0;
            return { team: t, turnPts: cur - base, totalPts: cur };
          });
          scored.sort((a, b) => b.turnPts - a.turnPts || b.totalPts - a.totalPts);
          scored.forEach((item, rankIdx) => {
            stageRankMap[item.team].push(rankIdx + 1);
          });
        }
      }

      const datasets = teams.map((team, idx) => {
        const col = TEAM_COLOR_MAP[team] || '#94a3b8';
        const isVis = chartVisibility.turn[team] !== false;
        let rawData = [];
        if (stage === 'turn2' && DATA.current_gw < 11) {
          rawData = [metric === 'rank' ? 1 : 0];
        } else if (metric === 'rank') {
          rawData = stageRankMap[team] || [];
        } else {
          const source = DATA.gw_points_progression ? DATA.gw_points_progression[team] : [];
          rawData = (source || []).slice(startIdx, endIdx);
        }

        const isHighlighted = (visibleCount <= 2 && isVis) || spotlightTeam === team;
        const grad = ctx.createLinearGradient(0, 0, 0, 260);
        grad.addColorStop(0, col + (isHighlighted ? '40' : '18'));
        grad.addColorStop(1, col + '00');

        return {
          label: team,
          data: rawData,
          hidden: !isVis,
          borderColor: col,
          backgroundColor: grad,
          fill: isHighlighted && metric !== 'rank',
          borderWidth: isHighlighted ? 3.6 : ((idx <= 1 || team === 'Ninh SS') ? 2.8 : 1.8),
          tension: 0.36,
          pointRadius: isHighlighted ? 5 : 4,
          pointHoverRadius: 8,
          pointBackgroundColor: col,
          pointBorderColor: '#04070e',
          pointBorderWidth: 2
        };
      });

      const isRank = metric === 'rank';
      turnChart = new Chart(ctx, {
        type: 'line',
        data: { labels, datasets },
        plugins: [broadcastChartPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { top: 20, bottom: 8, left: 6, right: 16 } },
          interaction: { mode: 'index', intersect: false },
          scales: {
            y: isRank ? {
              reverse: true,
              min: 1,
              max: Math.max(2, teams.length),
              ticks: { stepSize: 1, color: '#94a3b8', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' }, callback: v => '#' + v },
              grid: { color: 'rgba(255,255,255,0.06)', tickBorderDash: [4, 4] }
            } : {
              beginAtZero: true,
              ticks: { color: '#94a3b8', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' }, callback: v => v + 'đ' },
              grid: { color: 'rgba(255,255,255,0.06)' }
            },
            x: {
              offset: true,
              ticks: { color: '#cbd5e1', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' } },
              grid: { color: 'rgba(255,255,255,0.03)' }
            }
          },
          plugins: {
            broadcastOverlay: { isRank },
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(9, 14, 26, 0.96)',
              borderColor: 'rgba(6, 182, 212, 0.55)',
              borderWidth: 1,
              padding: 11,
              cornerRadius: 12,
              titleFont: { family: 'Plus Jakarta Sans', weight: '800', size: 12 },
              bodyFont: { family: 'JetBrains Mono', size: 11 },
              itemSort: (a, b) => isRank ? a.parsed.y - b.parsed.y : b.parsed.y - a.parsed.y,
              callbacks: {
                label: (c) => ` ${teamWithManager(c.dataset.label)}: ${isRank ? '#' + c.parsed.y : c.parsed.y + 'đ'}`
              }
            }
          }
        }
      });
    }

    function renderAllSeasonChart() {
      const ctx = document.getElementById('allSeasonChart').getContext('2d');
      if (allSeasonChart) allSeasonChart.destroy();

      const metric = document.getElementById('all-chart-metric')?.value || 'total_pts';
      const subEl = document.getElementById('all-chart-subtitle');
      subEl.textContent = metric === 'total_pts'
        ? `Tổng điểm tích lũy liên tục toàn mùa (GW1 – GW${DATA.current_gw})`
        : `Quỹ đạo thứ hạng chung cuộc toàn mùa (GW1 – GW${DATA.current_gw})`;

      const teams = DATA.league_124.map(s => s.team);
      ensureChartVisibilityInit(teams);
      buildCustomLegend('all-chart-legend', teams, 'all');

      const labels = Array.from({ length: DATA.current_gw }, (_, i) => `GW${i + 1}`);
      const isTotal = metric === 'total_pts';
      const visibleCount = teams.filter(t => chartVisibility.all[t] !== false).length;

      const datasets = teams.map((team, idx) => {
        const col = TEAM_COLOR_MAP[team] || '#94a3b8';
        const isVis = chartVisibility.all[team] !== false;
        const dataArr = isTotal
          ? (DATA.points_progression ? DATA.points_progression[team] : [])
          : (DATA.rank_progression[team] || []);

        const isHighlighted = (visibleCount <= 2 && isVis) || spotlightTeam === team;
        let bgFill = col;
        let fillMode = false;
        if (isTotal && (isHighlighted || idx <= 1 || team === 'Ninh SS')) {
          const grad = ctx.createLinearGradient(0, 0, 0, 260);
          grad.addColorStop(0, col + (isHighlighted ? '48' : '30'));
          grad.addColorStop(1, col + '00');
          bgFill = grad;
          fillMode = true;
        }

        return {
          label: team,
          data: dataArr,
          hidden: !isVis,
          borderColor: col,
          backgroundColor: bgFill,
          fill: fillMode,
          borderWidth: isHighlighted ? 3.6 : ((idx <= 1 || team === 'Ninh SS') ? 2.8 : 1.7),
          tension: 0.36,
          pointRadius: isHighlighted ? 5 : 3.8,
          pointHoverRadius: 8,
          pointBackgroundColor: col,
          pointBorderColor: '#04070e',
          pointBorderWidth: 1.8
        };
      });

      allSeasonChart = new Chart(ctx, {
        type: 'line',
        data: { labels, datasets },
        plugins: [broadcastChartPlugin],
        options: {
          responsive: true,
          maintainAspectRatio: false,
          layout: { padding: { top: 20, bottom: 8, left: 6, right: 16 } },
          interaction: { mode: 'index', intersect: false },
          scales: {
            y: isTotal ? {
              beginAtZero: false,
              ticks: { color: '#94a3b8', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' }, callback: v => v + 'đ' },
              grid: { color: 'rgba(255,255,255,0.06)' }
            } : {
              reverse: true,
              min: 1,
              max: Math.max(2, teams.length),
              ticks: { stepSize: 1, color: '#94a3b8', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' }, callback: v => '#' + v },
              grid: { color: 'rgba(255,255,255,0.06)' }
            },
            x: {
              offset: true,
              ticks: { color: '#cbd5e1', font: { size: 10, family: 'JetBrains Mono', weight: 'bold' } },
              grid: { color: 'rgba(255,255,255,0.03)' }
            }
          },
          plugins: {
            broadcastOverlay: { isRank: !isTotal },
            legend: { display: false },
            tooltip: {
              backgroundColor: 'rgba(9, 14, 26, 0.96)',
              borderColor: 'rgba(245, 158, 11, 0.55)',
              borderWidth: 1,
              padding: 11,
              cornerRadius: 12,
              titleFont: { family: 'Plus Jakarta Sans', weight: '800', size: 12 },
              bodyFont: { family: 'JetBrains Mono', size: 11 },
              itemSort: (a, b) => isTotal ? b.parsed.y - a.parsed.y : a.parsed.y - b.parsed.y,
              callbacks: {
                label: (c) => ` ${teamWithManager(c.dataset.label)}: ${isTotal ? c.parsed.y + 'đ' : '#' + c.parsed.y}`
              }
            }
          }
        }
      });
    }

    function populateSimManagers() {
      const sA = document.getElementById('sim-manager-a');
      const sB = document.getElementById('sim-manager-b');
      if (!sA || !sB || !DATA) return;
      const opts = DATA.league_124.map(s => `<option value="${s.team}">${formatLeagueTeamName(s.team)} (${getHlvLabel(s.team, s.manager)})</option>`).join('');
      sA.innerHTML = opts;
      sB.innerHTML = opts;
      if (DATA.league_124.length >= 2) {
        sA.value = DATA.league_124[1].team;
        sB.value = DATA.league_124[0].team;
      }
    }

    function runWhatIfSim() {
      if (!DATA) return;
      const mode = document.getElementById('sim-mode').value;
      const teamAName = document.getElementById('sim-manager-a').value || DATA.league_124[1].team;
      const teamBName = document.getElementById('sim-manager-b').value || DATA.league_124[0].team;

      const objA = DATA.league_124.find(x => x.team === teamAName) || DATA.league_124[1];
      const objB = DATA.league_124.find(x => x.team === teamBName) || DATA.league_124[0];

      const ptsA = parseInt(document.getElementById('slider-a').value);
      const ptsB = parseInt(document.getElementById('slider-b').value);
      const chipA = parseInt(document.getElementById('sim-chip-a').value);
      const chipB = parseInt(document.getElementById('sim-chip-b').value);

      const gwTotalA = ptsA + chipA;
      const gwTotalB = ptsB + chipB;
      document.getElementById('sim-pts-a').textContent = `${gwTotalA}đ` + (chipA > 0 ? ` (+${chipA})` : '');
      document.getElementById('sim-pts-b').textContent = `${gwTotalB}đ` + (chipB > 0 ? ` (+${chipB})` : '');

      const baseA = mode === 'turn2' ? (objA.turn2_pts || 0) : objA.total;
      const baseB = mode === 'turn2' ? (objB.turn2_pts || 0) : objB.total;

      const finalA = baseA + gwTotalA;
      const finalB = baseB + gwTotalB;
      const diff = finalA - finalB;

      const textEl = document.getElementById('sim-status-text');
      const badgeEl = document.getElementById('sim-gap-badge');
      textEl.textContent = `${teamWithManager(objA.team)} (${finalA}đ) vs ${teamWithManager(objB.team)} (${finalB}đ)`;

      if (diff > 0) {
        badgeEl.className = 'font-black text-emerald-400';
        badgeEl.textContent = `🏆 ${teamWithManager(objA.team)} THẮNG KÈO (+${diff}đ)`;
      } else if (diff === 0) {
        badgeEl.className = 'font-black text-amber-400';
        badgeEl.textContent = '🤝 HÒA KÈO KHÔNG PHÂN THẮNG BẠI';
      } else {
        badgeEl.className = 'font-black text-rose-400';
        badgeEl.textContent = `🏆 ${teamWithManager(objB.team)} THẮNG KÈO (+${Math.abs(diff)}đ)`;
      }
    }

    const CLUB_KITS = {
      ARS: { main: '#EF0107', sleeve: '#FFFFFF', collar: '#FFFFFF' },
      AVL: { main: '#670E36', sleeve: '#95BFE5', collar: '#95BFE5' },
      BHA: { main: '#0057B8', sleeve: '#FFFFFF', collar: '#FFFFFF' },
      BOU: { main: '#DA291C', sleeve: '#111827', collar: '#111827' },
      BRE: { main: '#E30613', sleeve: '#FFFFFF', collar: '#111827' },
      CHE: { main: '#034694', sleeve: '#034694', collar: '#FFFFFF' },
      COV: { main: '#7AD0F6', sleeve: '#7AD0F6', collar: '#0F172A' },
      CRY: { main: '#1B458F', sleeve: '#C4122E', collar: '#FFFFFF' },
      EVE: { main: '#003399', sleeve: '#003399', collar: '#FFFFFF' },
      FUL: { main: '#FFFFFF', sleeve: '#111827', collar: '#111827' },
      HUL: { main: '#F5A12D', sleeve: '#111827', collar: '#111827' },
      IPS: { main: '#3A64A3', sleeve: '#3A64A3', collar: '#FFFFFF' },
      LEE: { main: '#F8FAFC', sleeve: '#FACC15', collar: '#1D4ED8' },
      LIV: { main: '#C8102E', sleeve: '#C8102E', collar: '#FFFFFF' },
      MCI: { main: '#6CABDD', sleeve: '#6CABDD', collar: '#FFFFFF' },
      MUN: { main: '#DA291C', sleeve: '#DA291C', collar: '#111827' },
      NEW: { main: '#1E293B', sleeve: '#F8FAFC', collar: '#F8FAFC' },
      NFO: { main: '#DD0000', sleeve: '#DD0000', collar: '#FFFFFF' },
      SUN: { main: '#EB172B', sleeve: '#FFFFFF', collar: '#111827' },
      TOT: { main: '#F8FAFC', sleeve: '#F8FAFC', collar: '#132257' }
    };

    function getClubJerseySVG(team, isGK, badge) {
      const kit = isGK ? { main: '#F59E0B', sleeve: '#D97706', collar: '#111827' } : (CLUB_KITS[team] || { main: '#64748B', sleeve: '#475569', collar: '#FFFFFF' });
      const badgeHtml = badge ? `<span class="absolute -top-1 -right-1 w-4 h-4 rounded-full bg-amber-400 text-slate-950 font-black text-[9px] flex items-center justify-center border border-white shadow">${badge}</span>` : '';
      return `
        <div class="relative w-10 h-10 sm:w-11 sm:h-11 mx-auto drop-shadow-md">
          <svg viewBox="0 0 64 64" class="w-full h-full">
            <path d="M18 10 L26 6 L38 6 L46 10 L58 20 L51 30 L44 25 L44 56 L20 56 L20 25 L13 30 L6 20 Z" fill="${kit.main}" stroke="#0F172A" stroke-width="2" stroke-linejoin="round"/>
            <path d="M18 10 L6 20 L13 30 L20 25 Z" fill="${kit.sleeve}" stroke="#0F172A" stroke-width="1.5"/>
            <path d="M46 10 L58 20 L51 30 L44 25 Z" fill="${kit.sleeve}" stroke="#0F172A" stroke-width="1.5"/>
            <path d="M26 6 Q32 14 38 6" fill="none" stroke="${kit.collar}" stroke-width="2.5"/>
          </svg>
          ${badgeHtml}
        </div>
      `;
    }

    function populatePitchSelector() {
      const sel = document.getElementById('pitch-squad-selector');
      const hint = document.getElementById('pitch-selector-hint');
      if (!sel || !DATA) return;
      let opts = `<option value="DREAM_TEAM">🏆 Dream Team Mùa 2026/27 (${DATA.dream_team.total_pts}đ)</option>`;
      if (isVipUnlocked && DATA.league_124_squads) {
        DATA.league_124.forEach(s => {
          const sq = DATA.league_124_squads[s.team];
          if (sq) {
            const chipTag = sq.active_chip ? ` • ${sq.active_chip.toUpperCase()}` : '';
            opts += `<option value="${s.team}">🛡️ ${formatLeagueTeamName(s.team)} (${getHlvLabel(s.team, s.manager)}) — GW10: ${sq.gw_pts}đ${chipTag}</option>`;
          }
        });
        if (hint) hint.innerHTML = 'Chọn đội bóng bất kỳ để soi 15 cầu thủ ra sân GW10, So Găng 1v1 và Meta Sở Hữu Nội Bộ';
      } else {
        if (hint) hint.innerHTML = 'Đội hình 11 ngôi sao xuất sắc nhất mùa giải 2026/27 • Chạm vào từng cầu thủ trên sân để xem thông số';
      }
      sel.innerHTML = opts;
    }

    function inspectPitchPlayer(pid) {
      const p = currentPitchPlayers[pid];
      if (!p) return;
      const body = document.getElementById('pitch-inspector-body');
      const fourthCell = isVipUnlocked ? `
          <div class="bg-slate-950/90 p-2 rounded-xl border border-slate-800">
            <span class="text-[9px] text-slate-400 block font-sans">xGI / 90'</span>
            <b class="text-sm text-cyan-400">${p.xgi_90}</b>
          </div>` : `
          <div class="bg-slate-950/90 p-2 rounded-xl border border-slate-800">
            <span class="text-[9px] text-slate-400 block font-sans">Giá (£)</span>
            <b class="text-sm text-cyan-400">£${p.cost}m</b>
          </div>`;
      body.innerHTML = `
        <div class="flex items-center gap-3 mb-3">
          <div class="shrink-0">${getClubJerseySVG(p.team, p.pos === 'GKP', p.is_captain ? 'C' : (p.is_vc ? 'V' : ''))}</div>
          <div>
            <h4 class="text-base font-black text-white">${p.name} <span class="text-xs font-semibold text-cyan-400">(${p.team} • ${p.pos || 'PL'})</span></h4>
            <p class="text-[11px] text-slate-400">Giá thị trường: <b class="text-emerald-400 font-mono-numbers">£${p.cost}m</b> • Sở hữu: <b class="text-white font-mono-numbers">${p.selected_by}%</b></p>
          </div>
        </div>
        <div class="grid grid-cols-4 gap-2 text-center font-mono-numbers">
          <div class="bg-slate-950/90 p-2 rounded-xl border border-slate-800">
            <span class="text-[9px] text-slate-400 block font-sans">GW10</span>
            <b class="text-sm text-amber-400">${p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts}đ</b>
          </div>
          <div class="bg-slate-950/90 p-2 rounded-xl border border-slate-800">
            <span class="text-[9px] text-slate-400 block font-sans">Tổng Mùa</span>
            <b class="text-sm text-white">${p.pts}đ</b>
          </div>
          ${fourthCell}
          <div class="bg-slate-950/90 p-2 rounded-xl border border-slate-800">
            <span class="text-[9px] text-slate-400 block font-sans">Form</span>
            <b class="text-sm text-emerald-400">${p.form}</b>
          </div>
        </div>
      `;
    }

    function renderPitchView() {
      if (!DATA) return;
      const selEl = document.getElementById('pitch-squad-selector');
      let selVal = selEl?.value || 'DREAM_TEAM';
      if (!isVipUnlocked && selVal !== 'DREAM_TEAM') {
        selVal = 'DREAM_TEAM';
        if (selEl) selEl.value = 'DREAM_TEAM';
      }
      currentPitchPlayers = {};

      let gkList = [], defList = [], midList = [], fwdList = [], benchList = [];
      let isSeasonMode = true;
      let totalLabel = '';

      if (selVal === 'DREAM_TEAM' || !DATA.league_124_squads || !DATA.league_124_squads[selVal]) {
        const dt = DATA.dream_team;
        gkList = [{ ...dt.gk, pos: 'GKP' }];
        defList = dt.defs.map(x => ({ ...x, pos: 'DEF' }));
        midList = dt.mids.map(x => ({ ...x, pos: 'MID' }));
        fwdList = dt.fwds.map(x => ({ ...x, pos: 'FWD' }));
        benchList = dt.bench;
        totalLabel = `Tổng Mùa: ${dt.total_pts}đ`;
        document.getElementById('pitch-title').textContent = 'DREAM TEAM CHẶNG 1 — CHÍNH THỨC 2026/27';
        document.getElementById('pitch-subtitle').textContent = '11 ngôi sao ghi nhiều điểm nhất Premier League thực tế sau 10 vòng';
        document.getElementById('pitch-chip-badge').classList.add('hidden');
      } else {
        isSeasonMode = false;
        const sq = DATA.league_124_squads[selVal];
        gkList = sq.starting.GKP || [];
        defList = sq.starting.DEF || [];
        midList = sq.starting.MID || [];
        fwdList = sq.starting.FWD || [];
        benchList = sq.bench || [];
        totalLabel = `Điểm GW10: ${sq.gw_pts}đ`;
        document.getElementById('pitch-title').textContent = `ĐỘI HÌNH RA SÂN GW10 — ${selVal.toUpperCase()}`;
        document.getElementById('pitch-subtitle').textContent = `${getHlvLabel(selVal, sq.manager)} • Dữ liệu thực tế sau khi chốt sổ Auto-Sub`;
        const chipBadge = document.getElementById('pitch-chip-badge');
        if (sq.active_chip) {
          chipBadge.textContent = `⚡ CHIP: ${sq.active_chip.toUpperCase()}`;
          chipBadge.classList.remove('hidden');
        } else {
          chipBadge.classList.add('hidden');
        }
      }

      document.getElementById('dt-total-badge').textContent = totalLabel;

      const makeNode = (p, isGK) => {
        const pid = 'p_' + p.id + '_' + Math.random().toString(36).slice(2, 6);
        currentPitchPlayers[pid] = p;
        const ptsShow = isSeasonMode ? p.pts : (p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts);
        const capTag = p.is_captain ? 'C' : (p.is_vc ? 'V' : '');
        const pillColor = (isSeasonMode ? ptsShow >= 65 : ptsShow >= 10)
          ? 'bg-amber-400 text-slate-950 font-black'
          : ((isSeasonMode ? ptsShow >= 55 : ptsShow >= 6) ? 'bg-emerald-500 text-white font-bold' : 'bg-slate-900/95 text-slate-200');

        return `
          <div onclick="inspectPitchPlayer('${pid}')" class="pitch-player text-center cursor-pointer w-16 sm:w-20">
            ${getClubJerseySVG(p.team, isGK, capTag)}
            <div class="mt-0.5 bg-slate-950/90 rounded-t px-1 py-0.5 text-[9px] sm:text-[10px] font-bold text-white truncate border-x border-t border-slate-700/60">${p.name}</div>
            <div class="${pillColor} rounded-b px-1 py-0.5 text-[9px] font-mono-numbers shadow-sm">${ptsShow}đ • ${p.team}</div>
          </div>
        `;
      };

      document.getElementById('dt-pitch-container').innerHTML = `
        <div class="flex justify-center">${gkList.map(p => makeNode(p, true)).join('')}</div>
        <div class="flex justify-around items-center">${defList.map(p => makeNode(p, false)).join('')}</div>
        <div class="flex justify-around items-center">${midList.map(p => makeNode(p, false)).join('')}</div>
        <div class="flex justify-around items-center">${fwdList.map(p => makeNode(p, false)).join('')}</div>
      `;

      // Render Bench
      document.getElementById('dt-bench-container').innerHTML = benchList.map(b => {
        const pid = 'b_' + b.id + '_' + Math.random().toString(36).slice(2, 6);
        currentPitchPlayers[pid] = b;
        const ptsShow = isSeasonMode ? b.pts : b.gw_pts;
        return `
          <div onclick="inspectPitchPlayer('${pid}')" class="cursor-pointer bg-slate-900/90 hover:bg-slate-800 border border-slate-800 rounded-xl p-2 text-center transition">
            <span class="text-[9px] text-slate-400 block font-mono">${b.pos} • ${b.team}</span>
            <p class="text-[11px] font-bold text-white truncate">${b.name}</p>
            <span class="text-[10px] font-mono-numbers font-bold ${ptsShow >= 6 ? 'text-emerald-400' : 'text-slate-400'}">${ptsShow}đ</span>
          </div>
        `;
      }).join('');

      // Calculate Breakdown by Position
      const sumPts = (arr) => arr.reduce((acc, p) => acc + (isSeasonMode ? p.pts : (p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts)), 0);
      const gkPts = sumPts(gkList);
      const defPts = sumPts(defList);
      const midPts = sumPts(midList);
      const fwdPts = sumPts(fwdList);
      const totalAll = Math.max(1, gkPts + defPts + midPts + fwdPts);

      const bar = (title, pts, color) => {
        const pct = ((pts / totalAll) * 100).toFixed(1);
        return `
          <div>
            <div class="flex justify-between font-bold mb-1">
              <span class="text-slate-200">${title}</span>
              <span class="font-mono-numbers text-white">${pts}đ (${pct}%)</span>
            </div>
            <div class="w-full bg-slate-800 rounded-full h-1.5">
              <div class="${color} h-1.5 rounded-full" style="width: ${pct}%"></div>
            </div>
          </div>
        `;
      };

      document.getElementById('dt-breakdown-bars').innerHTML =
        bar('Hậu Vệ', defPts, 'bg-cyan-500') +
        bar('Tiền Vệ', midPts, 'bg-indigo-500') +
        bar('Tiền Đạo', fwdPts, 'bg-rose-500') +
        bar('Thủ Môn', gkPts, 'bg-amber-500');

      // Render Doughnut Chart
      const dCtx = document.getElementById('pitchDoughnutChart').getContext('2d');
      if (pitchDoughnut) pitchDoughnut.destroy();
      pitchDoughnut = new Chart(dCtx, {
        type: 'doughnut',
        data: {
          labels: ['DEF', 'MID', 'FWD', 'GKP'],
          datasets: [{
            data: [defPts, midPts, fwdPts, gkPts],
            backgroundColor: ['#06b6d4', '#6366f1', '#f43f5e', '#f59e0b'],
            borderWidth: 0
          }]
        },
        options: {
          responsive: true,
          maintainAspectRatio: false,
          cutout: '68%',
          plugins: { legend: { display: false } }
        }
      });

      // Render Club Exposure
      const allStarters = [...gkList, ...defList, ...midList, ...fwdList];
      const clubCounts = {};
      allStarters.forEach(p => {
        const pts = isSeasonMode ? p.pts : (p.eff_gw_pts !== undefined ? p.eff_gw_pts : p.gw_pts);
        if (!clubCounts[p.team]) clubCounts[p.team] = { count: 0, pts: 0 };
        clubCounts[p.team].count += 1;
        clubCounts[p.team].pts += pts;
      });
      const sortedClubs = Object.entries(clubCounts).sort((a, b) => b[1].pts - a[1].pts);
      document.getElementById('pitch-club-exposure').innerHTML = sortedClubs.map(([team, stat]) => `
        <span class="px-2.5 py-1 rounded-xl bg-slate-950/90 border border-slate-800 text-[11px] flex items-center gap-1.5">
          <span class="w-2 h-2 rounded-full" style="background-color: ${(CLUB_KITS[team]?.main) || '#94a3b8'}"></span>
          <b class="text-white">${team}</b> <span class="text-slate-400">(${stat.count} người)</span>: <b class="text-emerald-400 font-mono-numbers">${stat.pts}đ</b>
        </span>
      `).join('');

      // Auto inspect highest scorer
      const topId = Object.keys(currentPitchPlayers).sort((a, b) => {
        const pa = currentPitchPlayers[a];
        const pb = currentPitchPlayers[b];
        return (isSeasonMode ? pb.pts - pa.pts : (pb.eff_gw_pts || pb.gw_pts) - (pa.eff_gw_pts || pa.gw_pts));
      })[0];
      if (topId) inspectPitchPlayer(topId);
    }

    function populateRadarSelectors() {
      const s1 = document.getElementById('radar-player-1');
      const s2 = document.getElementById('radar-player-2');
      const opts = DATA.market_players.slice(0, 20).map(p =>
        `<option value="${p.name}">${p.name} (${p.team} • £${p.cost}m • ${p.pts}đ)</option>`
      ).join('');
      s1.innerHTML = opts;
      s2.innerHTML = opts;
      if (DATA.market_players.length > 8) {
        s1.value = 'Groß';
        s2.value = 'Tavernier';
      }
      updateComparison();
    }

    function updateComparison() {
      if (!DATA) return;
      const n1 = document.getElementById('radar-player-1').value;
      const n2 = document.getElementById('radar-player-2').value;
      const p1 = DATA.market_players.find(p => p.name === n1) || DATA.market_players[0];
      const p2 = DATA.market_players.find(p => p.name === n2) || DATA.market_players[1];

      document.getElementById('h2h-title').textContent = `${p1.name} vs ${p2.name}`;

      const compRow = (label, v1, v2, suffix = '') => {
        const sum = (v1 + v2) || 1;
        const pct1 = Math.max(10, Math.min(90, (v1 / sum) * 100));
        const pct2 = 100 - pct1;
        return `
          <div>
            <div class="flex justify-between font-bold text-white mb-1">
              <span class="text-cyan-400">${v1}${suffix} (${p1.name})</span>
              <span class="text-slate-400 font-sans text-[10px]">${label}</span>
              <span class="text-emerald-400">${v2}${suffix} (${p2.name})</span>
            </div>
            <div class="flex h-2 rounded-full overflow-hidden bg-slate-800">
              <div class="bg-cyan-500" style="width: ${pct1}%"></div>
              <div class="bg-emerald-500" style="width: ${pct2}%"></div>
            </div>
          </div>
        `;
      };

      if (isVipUnlocked) {
        document.getElementById('h2h-bars-container').innerHTML =
          compRow('Tổng Điểm Mùa', p1.pts, p2.pts, 'đ') +
          compRow('xGI / 90 Phút', p1.xgi_90, p2.xgi_90, '') +
          compRow('Form (4 Vòng)', p1.form, p2.form, '') +
          compRow('ICT Tấn Công', p1.ict, p2.ict, '') +
          compRow('Hiệu Suất Điểm/£1m', p1.value, p2.value, '');
      } else {
        document.getElementById('h2h-bars-container').innerHTML =
          compRow('Tổng Điểm Mùa', p1.pts, p2.pts, 'đ') +
          compRow('Form (4 Vòng)', p1.form, p2.form, '') +
          compRow('Tỷ Lệ Sở Hữu (%)', p1.selected_by, p2.selected_by, '%') +
          compRow('Giá Chuyển Nhượng (£m)', p1.cost, p2.cost, 'm');
      }

      // Update Radar
      const ctx = document.getElementById('marketRadarCanvas').getContext('2d');
      const norm = (val, max) => Math.min(100, Math.round((val / max) * 100));
      const radarLabels = isVipUnlocked
        ? ['Tổng Điểm', 'xGI/90', 'Form', 'ICT Index', 'Điểm/£1m']
        : ['Tổng Điểm', 'Form', 'Sở Hữu (%)', 'Giá (£m)'];
      const d1 = isVipUnlocked
        ? [norm(p1.pts, 80), norm(p1.xgi_90, 0.9), norm(p1.form, 10), norm(p1.ict, 100), norm(p1.value, 14)]
        : [norm(p1.pts, 80), norm(p1.form, 10), norm(p1.selected_by, 60), norm(p1.cost, 15)];
      const d2 = isVipUnlocked
        ? [norm(p2.pts, 80), norm(p2.xgi_90, 0.9), norm(p2.form, 10), norm(p2.ict, 100), norm(p2.value, 14)]
        : [norm(p2.pts, 80), norm(p2.form, 10), norm(p2.selected_by, 60), norm(p2.cost, 15)];

      if (radarChart) radarChart.destroy();
      radarChart = new Chart(ctx, {
        type: 'radar',
        data: {
          labels: radarLabels,
          datasets: [
            { label: p1.name, data: d1, backgroundColor: 'rgba(6, 182, 212, 0.25)', borderColor: '#06b6d4', pointBackgroundColor: '#06b6d4', borderWidth: 2 },
            { label: p2.name, data: d2, backgroundColor: 'rgba(16, 185, 129, 0.25)', borderColor: '#10b981', pointBackgroundColor: '#10b981', borderWidth: 2 }
          ]
        },
        options: {
          responsive: true, maintainAspectRatio: false,
          scales: { r: { angleLines: { color: 'rgba(255,255,255,0.1)' }, grid: { color: 'rgba(255,255,255,0.08)' }, pointLabels: { color: '#94a3b8', font: { size: 10, weight: 'bold' } }, ticks: { display: false, max: 100 } } },
          plugins: { legend: { labels: { color: '#f1f5f9', font: { size: 11, weight: 'bold' } } } }
        }
      });
    }

    function renderWatchdog() {
      const wd = DATA.watchdog;
      const inHtml = wd.rising.map(p => `
        <div class="p-2 rounded-xl bg-emerald-950/20 border border-emerald-800/40 flex items-center justify-between">
          <div><p class="font-bold text-white">${p.name} (${p.team})</p><p class="text-[10px] text-slate-400">£${p.cost}m • ${p.pts}đ</p></div>
          <span class="font-bold text-emerald-400 font-mono-numbers">${p.net_transfers}</span>
        </div>
      `).join('');
      const outHtml = wd.falling.map(p => `
        <div class="p-2 rounded-xl bg-rose-950/20 border border-rose-800/40 flex items-center justify-between">
          <div><p class="font-bold text-white">${p.name} (${p.team})</p><p class="text-[10px] text-slate-400">£${p.cost}m • ${p.pts}đ</p></div>
          <span class="font-bold text-rose-400 font-mono-numbers">${p.net_transfers}</span>
        </div>
      `).join('');
      document.getElementById('watchdog-container').innerHTML = `<div class="space-y-1.5">${inHtml}</div><div class="space-y-1.5">${outHtml}</div>`;
    }

    function renderCaptaincy() {
      document.getElementById('captaincy-container').innerHTML = DATA.captaincy.map((c, idx) => `
        <div class="bg-slate-950/80 p-3 rounded-xl border ${idx === 0 ? 'border-amber-500/50' : 'border-slate-800'} relative">
          <span class="absolute top-2 right-2 text-[9px] font-black px-1.5 py-0.5 rounded ${idx === 0 ? 'bg-amber-500/20 text-amber-400' : 'bg-slate-800 text-slate-300'}">#${idx + 1} Cap</span>
          <p class="font-black text-white text-sm">${c.name} (${c.team})</p>
          <p class="text-[11px] text-slate-400">${c.next_opp} • xGI/90 ${c.xgi_90} • DefCon/90 ${c.defcon_90}</p>
          <p class="text-[10px] text-slate-500">${c.avg_minutes_per_start}'/start • ${c.status === 'a' ? 'Fit' : 'Availability ' + (c.chance_next ?? 'unknown') + '%'}</p>
          <div class="mt-2 flex justify-between items-center font-mono-numbers">
            <span class="text-xs text-slate-400">FPL xP kế tiếp:</span>
            <span class="text-base font-black ${idx === 0 ? 'text-amber-400' : 'text-cyan-400'}">${Number(c.official_xp_next).toFixed(1)}</span>
          </div>
        </div>
      `).join('');
    }

    function filterPlayerPos(pos) {
      currentPosFilter = pos;
      ['ALL', 'FWD', 'MID', 'DEF', 'GKP'].forEach(p => {
        const btn = document.getElementById('btn-filter-' + p);
        if (btn) {
          btn.className = p === pos
            ? "market-filter-button px-2.5 py-1 rounded-lg bg-cyan-600 text-white font-bold text-[11px]"
            : "market-filter-button px-2.5 py-1 rounded-lg text-slate-400 hover:text-white text-[11px]";
          btn.setAttribute('aria-pressed', String(p === pos));
        }
      });
      renderMarketTable();
    }

    function renderMarketTable() {
      if (!DATA) return;
      const q = (document.getElementById('player-search').value || '').toLowerCase();
      const filtered = DATA.market_players.filter(p => {
        const matchPos = currentPosFilter === 'ALL' || p.pos === currentPosFilter;
        const matchQuery = !q || p.name.toLowerCase().includes(q) || p.team.toLowerCase().includes(q);
        return matchPos && matchQuery;
      });

      const headEl = document.getElementById('market-table-head');
      const subEl = document.getElementById('market-table-subtitle');
      if (headEl) {
        headEl.innerHTML = isVipUnlocked ? `
          <tr>
            <th class="p-2.5">Cầu Thủ</th>
            <th class="p-2.5">CLB / Vị Trí</th>
            <th class="p-2.5 text-right">Giá (£)</th>
            <th class="p-2.5 text-right font-black text-white">Tổng Điểm</th>
            <th class="p-2.5 text-right text-cyan-400 font-bold">xGI/90</th>
            <th class="p-2.5 text-right">Form</th>
            <th class="p-2.5 text-right font-bold text-emerald-400">Điểm/£1m</th>
            <th class="p-2.5 text-right">Sở Hữu (%)</th>
            <th class="p-2.5 text-center">Nhận Định</th>
          </tr>
        ` : `
          <tr>
            <th class="p-2.5">Cầu Thủ</th>
            <th class="p-2.5">CLB / Vị Trí</th>
            <th class="p-2.5 text-right">Giá (£)</th>
            <th class="p-2.5 text-right font-black text-white">Tổng Điểm</th>
            <th class="p-2.5 text-right">Form</th>
            <th class="p-2.5 text-right">Sở Hữu (%)</th>
          </tr>
        `;
      }
      if (subEl) {
        subEl.textContent = isVipUnlocked
          ? 'Đang hiển thị đầy đủ chỉ số Moneyball (xGI/90, Điểm/£1m & Nhận định chuyên sâu)'
          : 'Lọc theo vị trí hoặc tìm tên cầu thủ để tra cứu phong độ & tỷ lệ sở hữu';
      }

      document.getElementById('market-table-body').innerHTML = filtered.length ? filtered.map(p => isVipUnlocked ? `
        <tr class="hover:bg-slate-800/40 transition">
          <td class="p-2.5 font-bold text-white">${p.name}</td>
          <td class="p-2.5 text-slate-400 font-mono text-[11px]">${p.pos} • ${p.team}</td>
          <td class="p-2.5 text-right font-mono-numbers">£${p.cost}m</td>
          <td class="p-2.5 text-right font-mono-numbers font-black text-white">${p.pts}</td>
          <td class="p-2.5 text-right font-mono-numbers font-bold text-cyan-400">${p.xgi_90}</td>
          <td class="p-2.5 text-right font-mono-numbers">${p.form}</td>
          <td class="p-2.5 text-right font-mono-numbers font-bold text-emerald-400">${p.value}</td>
          <td class="p-2.5 text-right font-mono-numbers text-slate-400">${p.selected_by}%</td>
          <td class="p-2.5 text-center"><span class="px-2 py-0.5 rounded-full text-[10px] bg-slate-900 text-slate-300 border border-slate-700">${p.tag}</span></td>
        </tr>
      ` : `
        <tr class="hover:bg-slate-800/40 transition">
          <td class="p-2.5 font-bold text-white">${p.name}</td>
          <td class="p-2.5 text-slate-400 font-mono text-[11px]">${p.pos} • ${p.team}</td>
          <td class="p-2.5 text-right font-mono-numbers">£${p.cost}m</td>
          <td class="p-2.5 text-right font-mono-numbers font-black text-white">${p.pts}</td>
          <td class="p-2.5 text-right font-mono-numbers">${p.form}</td>
          <td class="p-2.5 text-right font-mono-numbers text-slate-400">${p.selected_by}%</td>
        </tr>
      `).join('') : `<tr><td colspan="${isVipUnlocked ? 9 : 6}" class="p-6 text-center text-slate-400">Không tìm thấy cầu thủ phù hợp. Hãy thử tên hoặc vị trí khác.</td></tr>`;
    }

    function renderFixtureTable() {
      if (!DATA) return;
      const headers = DATA.gw_headers.map(h => `<th class="p-3 text-center">${h}</th>`).join('');
      document.getElementById('fixture-thead').innerHTML = `
        <tr>
          <th class="p-3 w-36">Câu Lạc Bộ</th>
          ${headers}
          <th class="p-3 text-center font-bold text-emerald-400">FDR TB</th>
          ${isVipUnlocked ? '<th class="p-3 text-left text-amber-300">Ngôi Sao Trọng Tâm</th>' : ''}
        </tr>
      `;

      document.getElementById('fixture-table-body').innerHTML = DATA.fixtures.map(f => {
        const lbl = String(f.avg_label || f.avg);
        const dotColor = lbl.includes('Mềm') ? 'bg-emerald-400' : (lbl.includes('Xương') ? 'bg-rose-500' : 'bg-slate-400');
        const textColor = lbl.includes('Mềm') ? 'text-emerald-400' : (lbl.includes('Xương') ? 'text-rose-400' : 'text-slate-300');
        const matchCells = f.matches.map(m =>
          `<td class="p-2.5 text-center"><span class="badge-diff-${m.diff} px-2 py-0.5 rounded-md text-[10px] font-extrabold inline-block w-16 text-center shadow-sm">${m.opp}</span></td>`
        ).join('');
        const stratCell = isVipUnlocked
          ? `<td class="p-3 text-[11px] text-slate-300">${f.strat}</td>`
          : '';

        return `
          <tr class="hover:bg-slate-800/40 transition">
            <td class="p-3 font-bold text-white flex items-center gap-2"><span class="w-1.5 h-1.5 rounded-full ${dotColor}"></span>${f.team}</td>
            ${matchCells}
            <td class="p-3 text-center font-bold font-mono-numbers ${textColor}">${lbl}</td>
            ${stratCell}
          </tr>
        `;
      }).join('');
    }

    function selectVipGameweek(gameweek) {
      selectedVipGw = Number(gameweek);
      renderVipVault();
      document.querySelector('#vip-fixture-outlook button[aria-pressed="true"]')?.focus();
    }

    function renderVipVault() {
      const v = DATA?.vip_vault;
      const statsGrid = document.getElementById('vip-stats-grid');
      const chipsGrid = document.getElementById('vip-chips-grid');
      const squadBody = document.getElementById('vip-squad-tbody');
      const fixtureOutlook = document.getElementById('vip-fixture-outlook');
      const fixtureSummary = document.getElementById('vip-fixture-summary');
      const strategyNotes = document.getElementById('vip-strategy-notes');
      if (!statsGrid || !chipsGrid || !squadBody) return;
      if (!v) {
        statsGrid.innerHTML = '<div class="text-xs text-slate-400">Vault đang được mã hóa. Hãy mở khóa sau khi dữ liệu mã hóa được đồng bộ.</div>';
        chipsGrid.innerHTML = '';
        squadBody.innerHTML = '';
        if (fixtureOutlook) fixtureOutlook.innerHTML = '';
        if (fixtureSummary) fixtureSummary.innerHTML = '';
        if (strategyNotes) strategyNotes.innerHTML = '';
        return;
      }

      const escapeHtml = value => String(value ?? '').replace(/[&<>"']/g, char => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[char]));
      const currentGw = Number(DATA.current_gw) || 0;
      const nextGw = Number(DATA.next_gw) || currentGw + 1;
      const chipDeadlineGw = 19;
      const chips = Array.isArray(v.phase1_chips) ? v.phase1_chips : [];
      const unusedChips = chips.filter(chip => !chip.used);
      const roundsLeft = Math.max(0, chipDeadlineGw - nextGw + 1);
      const chipWindowLabel = unusedChips.length === 0
        ? 'Đã dùng đủ chip Phase 1'
        : nextGw <= chipDeadlineGw
          ? `Còn ${roundsLeft} lượt: GW${nextGw}–GW${chipDeadlineGw}`
          : `Đã qua GW${chipDeadlineGw}: còn ${unusedChips.length} chip chưa dùng`;
      const leaderName = escapeHtml(v.leader_name || '—');
      const overallRank = Number(v.overall_rank);
      const totalPoints = Number(v.total_points);
      const gapToLeader = Number(v.gap_to_leader);
      const bankItb = Number(v.bank_itb);
      const formatNumber = value => Number.isFinite(value) ? value.toLocaleString('vi-VN') : '—';
      const formatMoney = value => Number.isFinite(value) ? value.toFixed(1) : '—';

      statsGrid.innerHTML = `
        <div class="bg-slate-950/90 p-3 rounded-xl border border-slate-800">
          <span class="text-[10px] uppercase font-bold text-slate-400">Tổng Điểm / Rank</span>
          <p class="text-xl font-black text-cyan-400 font-mono-numbers">${formatNumber(totalPoints)}đ</p>
          <span class="text-[10px] text-slate-400">#${formatNumber(overallRank)}</span>
        </div>
        <div class="bg-slate-950/90 p-3 rounded-xl border border-slate-800">
          <span class="text-[10px] uppercase font-bold text-slate-400">Ngân Sách Dư (ITB)</span>
          <p class="text-xl font-black text-emerald-400 font-mono-numbers">£${formatMoney(bankItb)}m</p>
          <span class="text-[10px] text-slate-400">Tiền mặt theo dữ liệu đồng bộ</span>
        </div>
        <div class="bg-slate-950/90 p-3 rounded-xl border border-slate-800">
          <span class="text-[10px] uppercase font-bold text-slate-400">Chênh Lệch Với #1 (${leaderName})</span>
          <p class="text-xl font-black text-amber-400 font-mono-numbers">${Number.isFinite(gapToLeader) ? `${gapToLeader > 0 ? '+' : ''}${gapToLeader}` : '—'}đ</p>
          <span class="text-[10px] text-slate-400">Bảng 124+ | NÁT</span>
        </div>
        <div class="bg-slate-950/90 p-3 rounded-xl border border-slate-800">
          <span class="text-[10px] uppercase font-bold text-slate-400">Chip Phase 1 Còn Lại</span>
          <p class="text-xl font-black text-purple-400 font-mono-numbers">${unusedChips.length} Chip</p>
          <span class="text-[10px] text-rose-300 font-bold">${escapeHtml(chipWindowLabel)}</span>
        </div>
      `;

      chipsGrid.innerHTML = chips.map(chip => {
        const expired = !chip.used && nextGw > chipDeadlineGw;
        const status = chip.used ? 'ĐÃ DÙNG' : expired ? 'QUÁ HẠN' : 'SẴN SÀNG';
        const tone = chip.used || expired
          ? 'bg-slate-900/45 border-slate-800 opacity-75 text-slate-400'
          : 'bg-emerald-950/20 border-emerald-500/40 text-emerald-300';
        return `
          <div class="p-2.5 rounded-xl border ${tone}">
            <p class="text-[10px]">${escapeHtml(chip.name)}</p>
            <p class="text-xs font-black mt-0.5">${status}</p>
          </div>
        `;
      }).join('');

      const squad = Array.isArray(v.squad) ? v.squad : [];
      const fixtureRows = Array.isArray(DATA.fixtures) ? DATA.fixtures : [];
      const fixturesByTeam = new Map(fixtureRows.map(row => [String(row.short || '').toUpperCase(), row]));
      const getFixture = (player, index) => {
        const row = fixturesByTeam.get(String(player.team || '').toUpperCase());
        const match = row?.matches?.[index];
        if (!match?.opp) return null;
        const diff = Number(match.diff);
        return { opp: String(match.opp), diff: Number.isFinite(diff) ? diff : null };
      };
      const roundLabels = Array.isArray(DATA.gw_headers) ? DATA.gw_headers : [];
      const targetRounds = roundLabels.map((label, index) => {
        const parsed = Number(String(label).match(/\d+/)?.[0]);
        return { label: String(label), gw: Number.isFinite(parsed) ? parsed : nextGw + index, index };
      });
      if (!targetRounds.length) {
        const matchCount = Math.max(0, ...fixtureRows.map(row => Array.isArray(row.matches) ? row.matches.length : 0));
        for (let index = 0; index < matchCount; index++) targetRounds.push({ label: `GW${nextGw + index}`, gw: nextGw + index, index });
      }
      let selectedIndex = targetRounds.findIndex(round => round.gw === selectedVipGw);
      if (selectedIndex < 0) {
        selectedIndex = targetRounds.findIndex(round => round.gw === nextGw);
        if (selectedIndex < 0) selectedIndex = 0;
      }
      const selectedRound = targetRounds[selectedIndex] || { label: `GW${nextGw}`, gw: nextGw, index: 0 };
      selectedVipGw = selectedRound.gw;
      const roundData = (round) => squad.map(player => ({ player, fixture: getFixture(player, round.index) }));
      const summarizeRound = round => {
        const rows = roundData(round);
        const scheduled = rows.filter(row => row.fixture);
        const rated = scheduled.filter(row => Number.isFinite(row.fixture.diff));
        const favorable = rated.filter(row => row.fixture.diff >= 1 && row.fixture.diff <= 2);
        const starters = favorable.filter(row => !row.player.is_bench);
        const bench = favorable.filter(row => row.player.is_bench);
        const avg = rated.length ? rated.reduce((sum, row) => sum + row.fixture.diff, 0) / rated.length : null;
        return { rows, scheduled, rated, favorable, starters, bench, avg };
      };
      const selectedSummary = summarizeRound(selectedRound);

      if (fixtureOutlook) {
        fixtureOutlook.innerHTML = targetRounds.map(round => {
          const summary = summarizeRound(round);
          const avg = summary.avg === null ? '—' : summary.avg.toFixed(1);
          return `
            <button type="button" class="vip-fixture-button" onclick="selectVipGameweek(${round.gw})" aria-pressed="${round.gw === selectedRound.gw}" aria-label="${escapeHtml(round.label)}, FDR trung bình ${avg}, ${summary.favorable.length} cầu thủ có FDR từ 1 đến 2">
              <span class="vip-fixture-button__gw">${escapeHtml(round.label)}</span>
              <span class="vip-fixture-button__avg">FDR ${avg}</span>
              <span class="vip-fixture-button__good">${summary.favorable.length}/${squad.length} thuận</span>
            </button>
          `;
        }).join('');
      }
      const fixtureStats = [
        ['Có Lịch', `${selectedSummary.scheduled.length}/${squad.length}`, 'Cầu thủ có đối thủ'],
        ['FDR Trung Bình', selectedSummary.avg === null ? '—' : selectedSummary.avg.toFixed(1), 'Trên lịch đã có FDR'],
        ['Đá Chính FDR 1–2', `${selectedSummary.starters.length}/11`, 'Thuận lịch'],
        ['Dự Bị FDR 1–2', `${selectedSummary.bench.length}/4`, 'Thuận lịch']
      ];
      if (fixtureSummary) {
        fixtureSummary.innerHTML = fixtureStats.map(([label, value, hint]) => `
          <div class="vip-insight-card">
            <p class="vip-insight-label">${label}</p>
            <p class="vip-insight-value font-mono-numbers">${value}</p>
            <p class="mt-1 text-[9px] text-slate-400">${hint}</p>
          </div>
        `).join('');
      }
      const selectedLabel = document.getElementById('vip-fixture-selected');
      const fixtureColumnLabel = document.getElementById('vip-fixture-column-gw');
      if (selectedLabel) selectedLabel.textContent = `${selectedRound.label} · ${selectedSummary.scheduled.length}/${squad.length} cầu thủ có lịch`;
      if (fixtureColumnLabel) fixtureColumnLabel.textContent = selectedRound.label;

      const positionCounts = ['DEF', 'MID', 'FWD'].map(position => squad.filter(player => !player.is_bench && player.pos === position).length);
      const formationBadge = document.getElementById('vip-formation-badge');
      if (formationBadge) formationBadge.textContent = `${positionCounts.join('-')} · ${squad.filter(player => !player.is_bench).length} đá chính / ${squad.filter(player => player.is_bench).length} dự bị`;
      squadBody.innerHTML = squad.map(player => {
        const fixture = getFixture(player, selectedRound.index);
        const diff = fixture?.diff;
        const safeDiff = Number.isFinite(diff) && diff >= 1 && diff <= 5 ? diff : null;
        const fixtureMarkup = fixture
          ? `<span class="vip-fixture-pill ${safeDiff ? `badge-diff-${safeDiff}` : 'bg-slate-700 text-slate-200'}">${escapeHtml(fixture.opp)}</span><span class="ml-1 text-[9px] text-slate-400">${safeDiff ? `FDR ${safeDiff}` : 'chưa có FDR'}</span>`
          : '<span class="text-[10px] text-slate-500">Chưa có lịch</span>';
        const role = player.is_bench ? 'SUB' : escapeHtml(player.pos || '—');
        const captain = player.is_captain ? '<span class="ml-1 rounded bg-amber-400/15 px-1 text-[9px] font-black text-amber-300">C</span>'
          : player.is_vc ? '<span class="ml-1 rounded bg-cyan-400/15 px-1 text-[9px] font-black text-cyan-300">VC</span>' : '';
        const cost = Number(player.cost);
        const points = Number(player.pts);
        return `
          <tr class="${player.is_bench ? 'opacity-70 bg-slate-900/40' : ''}">
            <td class="p-1.5 font-mono text-[10px] text-slate-400">${role}</td>
            <td class="p-1.5"><span class="font-bold text-white">${escapeHtml(player.name)}${captain}</span><span class="block text-[10px] text-slate-400">${escapeHtml(player.team)}</span></td>
            <td class="p-1.5 whitespace-nowrap">${fixtureMarkup}</td>
            <td class="p-1.5 text-right font-mono-numbers">£${formatMoney(cost)}m</td>
            <td class="p-1.5 text-right font-mono-numbers font-bold text-emerald-400">${formatNumber(points)}đ</td>
          </tr>
        `;
      }).join('');

      if (strategyNotes) {
        const goodStarting = selectedSummary.starters.map(row => row.player.name).filter(Boolean);
        const goodBench = selectedSummary.bench.map(row => row.player.name).filter(Boolean);
        const captain = squad.find(player => player.is_captain);
        const viceCaptain = squad.find(player => player.is_vc);
        const listNames = names => names.length ? names.slice(0, 5).map(escapeHtml).join(', ') + (names.length > 5 ? ` và ${names.length - 5} người khác` : '') : 'Chưa có cầu thủ ở ngưỡng FDR 1–2.';
        strategyNotes.innerHTML = `
          <div class="grid grid-cols-2 gap-2">
            <div class="vip-insight-card"><p class="vip-insight-label">C / VC ĐỘI HÌNH GW${currentGw || '—'}</p><p class="mt-1 text-sm font-black text-white">${escapeHtml(captain?.name || '—')}</p><p class="text-[10px] text-slate-400">VC: ${escapeHtml(viceCaptain?.name || '—')}</p></div>
            <div class="vip-insight-card"><p class="vip-insight-label">Chip Phase 1</p><p class="mt-1 text-sm font-black text-amber-300">${unusedChips.length} còn lại</p><p class="text-[10px] text-slate-400">${escapeHtml(chipWindowLabel)}</p></div>
          </div>
          <div class="vip-insight-card"><p class="vip-insight-label">Đá chính thuận lịch · ${selectedRound.label}</p><p class="mt-1 text-[11px] leading-relaxed text-slate-200">${listNames(goodStarting)}</p></div>
          <div class="vip-insight-card"><p class="vip-insight-label">Dự bị thuận lịch · ${selectedRound.label}</p><p class="mt-1 text-[11px] leading-relaxed text-slate-200">${listNames(goodBench)}</p></div>
          <p class="px-1 text-[10px] leading-relaxed text-slate-400">Đội hình, C/VC và điểm lấy từ kỳ FPL gần nhất đã đồng bộ. Lịch và FDR lấy từ dữ liệu hiện có; không tự sinh dự báo điểm hay đề xuất chuyển nhượng.</p>
        `;
      }
    }

    // NAVIGATION & AUTH
    function switchTab(tabId) {
      const targetTab = document.getElementById('tab-' + tabId);
      if (!targetTab) return;
      document.querySelectorAll('.tab-content').forEach(el => el.classList.add('hidden'));
      document.querySelectorAll('#main-navigation button').forEach(el => {
        el.classList.remove('text-cyan-400', 'text-amber-400');
        el.classList.add('text-slate-400');
        el.removeAttribute('aria-current');
      });
      targetTab.classList.remove('hidden');
      const activeNav = document.getElementById('nav-' + tabId);
      if (activeNav) {
        activeNav.classList.remove('text-slate-400');
        activeNav.classList.add(tabId === 'vip-vault' ? 'text-amber-400' : 'text-cyan-400');
        activeNav.setAttribute('aria-current', 'page');
      }
      if (tabId === 'market' && DATA) updateComparison();
      if (tabId === 'pitch' && DATA) renderPitchView();
      if (window.scrollY > 120) window.scrollTo({ top: 0, behavior: 'instant' });
      requestAnimationFrame(() => window.dispatchEvent(new Event('resize')));
    }

    function handleVipButton() { isVipUnlocked ? switchTab('vip-vault') : togglePasswordModal(); }
    function openPasswordModal() {
      document.getElementById('password-modal').classList.remove('hidden');
      document.getElementById('pass-error').classList.add('hidden');
      document.getElementById('vip-pass-input').value = '';
    }
    function togglePasswordModal() {
      document.getElementById('password-modal').classList.toggle('hidden');
      document.getElementById('pass-error').classList.add('hidden');
      document.getElementById('vip-pass-input').value = '';
    }
    async function verifyPassword() {
      const input = document.getElementById('vip-pass-input').value;
      const error = document.getElementById('pass-error');
      if (input.length < 20) {
        error.textContent = 'Mật khẩu Vault cần ít nhất 20 ký tự.';
        error.classList.remove('hidden');
        return;
      }
      try {
        const privateData = await decryptVipPayload(input);
        PRIVATE_DATA = privateData;
        DATA = { ...PUBLIC_DATA, ...PRIVATE_DATA };
        if (window.HUB_MODE === 'ioc') {
          DATA.league_main_backup = DATA.league_124;
          DATA.league_124 = DATA.league_ioc;
          DATA.league_124_squads = DATA.league_ioc_squads;
          DATA.turn1_awards = DATA.ioc_turn1_awards;
          DATA.rank_progression = DATA.ioc_rank_progression;
          DATA.points_progression = DATA.ioc_points_progression;
          DATA.gw_points_progression = DATA.ioc_gw_points_progression;
          DATA.league_ioc = DATA.league_main_backup;
        }
        isVipUnlocked = true;
        togglePasswordModal();
        applyVipState();
        renderAll();
        switchTab(window.HUB_MODE === 'ioc' ? 'standings' : 'vip-vault');
      } catch (err) {
        console.warn('VIP Vault decrypt failed:', err.message);
        error.textContent = PUBLIC_DATA?.vip_vault_encrypted
          ? 'Không mở được Vault. Kiểm tra mật khẩu hoặc trạng thái mã hóa.'
          : 'Chưa có dữ liệu Vault được mã hóa để mở.';
        error.classList.remove('hidden');
      }
    }
    function lockVipVault() {
      isVipUnlocked = false;
      PRIVATE_DATA = null;
      DATA = PUBLIC_DATA;
      window.location.reload();
    }
    function applyVipState() {
      const navVip = document.getElementById('nav-vip-vault');
      const vipIcon = document.getElementById('vip-icon');
      const vipLabel = document.getElementById('vip-label');
      const pitchDeepAnalytics = document.getElementById('pitch-vip-deep-analytics');
      const marketCapCard = document.getElementById('market-vip-captaincy-card');

      if (isVipUnlocked) {
        navVip.classList.remove('hidden'); navVip.classList.add('flex');
        vipIcon.className = "fa-solid fa-lock-open text-emerald-400"; vipLabel.textContent = "VIP Mở";
        pitchDeepAnalytics?.classList.remove('hidden');
        marketCapCard?.classList.remove('hidden');
      } else {
        navVip.classList.add('hidden'); navVip.classList.remove('flex');
        vipIcon.className = "fa-solid fa-lock text-amber-400"; vipLabel.textContent = "VIP Vault";
        pitchDeepAnalytics?.classList.add('hidden');
        marketCapCard?.classList.add('hidden');
      }
      updateSpotlightBanner();
      if (DATA) {
        populatePitchSelector();
        renderPitchView();
        updateComparison();
        renderMarketTable();
        renderFixtureTable();
      }
    }
    function renderHaoTamModal() {
      const benefactors = getTurn1Benefactors();
      const intro = document.getElementById('haotam-modal-intro');
      const list = document.getElementById('haotam-modal-sponsors');
      const button = document.getElementById('haotam-modal-close');
      if (!intro || !list || !button) return;
      list.replaceChildren();
      if (!benefactors.length) {
        intro.textContent = 'Chưa có đủ dữ liệu để chốt danh sách Chặng 1.';
        button.textContent = 'Đóng';
        return;
      }
      intro.textContent = 'Suất Nhà Hảo Tâm duy nhất dành cho đại diện nhóm đồng điểm thấp nhất Chặng 1 (GW1–GW10):';
      benefactors.forEach(item => {
        const row = document.createElement('p');
        row.className = 'flex items-center justify-between gap-3 rounded-xl bg-slate-900/80 px-3 py-2 text-left';
        const coach = document.createElement('b');
        coach.className = 'text-white';
        coach.textContent = getHlvLabel(item.team, item.manager);
        const points = document.createElement('span');
        points.className = 'shrink-0 font-mono-numbers text-rose-300';
        points.textContent = `${item.turn1Score} điểm · Chặng 1`;
        row.append(coach, points);
        list.append(row);
      });
      button.textContent = 'Xin đa tạ Nhà Hảo Tâm 🎖️';
    }

    function renderDiamondSponsorModal() {
      const sponsors = getSeasonDiamondSponsors();
      const intro = document.getElementById('diamond-modal-intro');
      const list = document.getElementById('diamond-modal-sponsors');
      const button = document.getElementById('diamond-modal-close');
      if (!intro || !list || !button) return;
      list.replaceChildren();
      if (!sponsors.length) {
        intro.textContent = 'Chưa có đủ dữ liệu tổng mùa để xác định nhà tài trợ kim cương.';
        button.textContent = 'Đóng';
        return;
      }
      intro.textContent = `${sponsors.length} HLV đang có tổng điểm thấp nhất mùa; cùng nhận danh hiệu Nhà Tài Trợ Kim Cương:`;
      sponsors.forEach(item => {
        const row = document.createElement('p');
        row.className = 'flex items-center justify-between gap-3 rounded-xl bg-slate-900/80 px-3 py-2 text-left';
        const coach = document.createElement('b');
        coach.className = 'text-white';
        coach.textContent = getHlvLabel(item.team, item.manager);
        const points = document.createElement('span');
        points.className = 'shrink-0 font-mono-numbers text-amber-300';
        points.textContent = `${item.seasonScore} điểm mùa`;
        row.append(coach, points);
        list.append(row);
      });
      button.textContent = `BTC xin ghi nhận ${sponsors.length} nhà tài trợ 💎`;
    }

    function openHaoTamModal() {
      renderHaoTamModal();
      document.getElementById('haotam-modal')?.classList.remove('hidden');
    }
    function openDiamondSponsorModal() {
      renderDiamondSponsorModal();
      document.getElementById('diamond-sponsor-modal')?.classList.remove('hidden');
    }
    function closeHaoTamModal() { document.getElementById('haotam-modal').classList.add('hidden'); }
    function closeDiamondSponsorModal() { document.getElementById('diamond-sponsor-modal').classList.add('hidden'); }
    function openSamsungModal() {
      const modal = document.getElementById('samsung-modal');
      if (!modal) return;
      if (DATA && DATA.league_124) {
        const l = DATA.league_124;
        const ninh = l.find(x => x.team === 'Ninh SS') || l[0];
        const t2Sorted = [...l].sort((a, b) => (b.turn2_pts || 0) - (a.turn2_pts || 0) || b.total - a.total);
        const t2Rank = t2Sorted.findIndex(x => x.team === ninh.team) + 1;
        const t2Top = t2Sorted[0]?.turn2_pts || 0;
        const t2GapTop = Math.max(0, t2Top - (ninh.turn2_pts || 0));
        const ovSorted = [...l].sort((a, b) => b.total - a.total);
        const ovRank = ovSorted.findIndex(x => x.team === ninh.team) + 1;
        const minTotal = ovSorted[ovSorted.length - 1]?.total || 0;
        const gapBottom = Math.max(0, ninh.total - minTotal);
        const isHighFlying = t2Rank <= 3;

        document.getElementById('samsung-modal-icon').textContent = isHighFlying ? '🚀' : '🔱';
        document.getElementById('samsung-modal-title').textContent = isHighFlying
          ? 'NINH CA XUẤT SƠN — XANH SAMSUNG LÊN ĐỜI'
          : 'NINH SƯ HUYNH BẾ QUAN — SẮP LÊN XANH POSEIDON';
        document.getElementById('samsung-modal-intro').innerHTML = isHighFlying
          ? `Đòi màu <b class="text-blue-400">Xanh Samsung</b> xong,<br><b>Ninh Ca</b> im lặng âm thầm lên FW.<br>Chặng Hai chễm chệ mâm trên (<b class="text-emerald-400">Top ${t2Rank}</b>),<br>Anh em chỉ đợi <b>Ninh huynh</b>... gáy vang!`
          : `Áo xanh <b class="text-blue-400">Samsung</b> rõ tươi,<br>Mà sao điểm số cứ trôi từ từ.<br><b>Ninh Ca</b> bế quan lâu chưa,<br>Hay là đang đợi... <b class="text-cyan-400">Xanh Poseidon</b>?`;
        document.getElementById('samsung-modal-stats').innerHTML = `
          <p>🏆 <b>Chiến tích để đời:</b> Kỷ lục <b class="text-amber-300">${ninh.best_gw}đ (GW${ninh.best_gw_num})</b></p>
          <p>🔥 <b>Chặng 2 (GW11–GW${DATA.current_gw}):</b> Hạng <b class="text-blue-400">#${t2Rank} (${ninh.turn2_pts || 0}đ)</b> — ${t2GapTop === 0 ? '<b class="text-emerald-400">đang ngồi mâm trên dẫn đầu!</b>' : `kém đỉnh #1 đúng <b>${t2GapTop}đ</b>!`}</p>
          <p>🌍 <b>Tổng toàn mùa:</b> Hạng <b class="text-white">#${ovRank} (${ninh.total}đ)</b> — cách đáy bảng <b class="text-emerald-400">+${gapBottom}đ</b>!</p>
        `;
        document.getElementById('samsung-modal-quote').innerHTML = isHighFlying
          ? '"Update firmware trong im lặng, nhuộm xanh cả bảng —<br>chỉ sợ cuối chặng Ninh sư huynh lại bế quan quên gáy!"'
          : '"Kỷ lục đầu mùa vẫn còn đó — mời Ninh sư huynh xuất sơn sớm,<br>kẻo anh em lại nâng cấp lên Xanh Poseidon nhé!"';
        document.getElementById('samsung-modal-btn').textContent = isHighFlying
          ? 'Đóng Lại — Đợi Ninh Ca Gáy Nhé 😏'
          : 'Đóng Lại — Hẹn Ninh Ca Xuất Sơn Vòng Sau 😅';
      }
      modal.classList.remove('hidden');
    }
    function closeSamsungModal() { document.getElementById('samsung-modal').classList.add('hidden'); }

    window.addEventListener('DOMContentLoaded', async () => {
      if ('serviceWorker' in navigator) {
        try {
          await navigator.serviceWorker.register('./sw.js');
          await navigator.serviceWorker.ready;
          if (!navigator.serviceWorker.controller) {
            await new Promise(resolve => {
              const timeout = setTimeout(resolve, 2500);
              navigator.serviceWorker.addEventListener('controllerchange', () => {
                clearTimeout(timeout);
                resolve();
              }, { once: true });
            });
          }
        } catch (error) {
          console.error('Offline support registration failed:', error);
        }
      }
      applyVipState();
      loadLiveData();
    });
