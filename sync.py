import requests
import json
import os
import base64
import tempfile
from datetime import datetime, timezone
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC

FPL_BASE = "https://fantasy.premierleague.com/api"
MY_TEAM_ID = 707471
LEAGUE_124_ID = 1473576
LEAGUE_IOC_ID = 155330
VAULT_KDF_ITERATIONS = 600_000

HEADERS = {
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
}

def fetch_json(endpoint):
    url = f"{FPL_BASE}/{endpoint}"
    r = requests.get(url, headers=HEADERS, timeout=15)
    r.raise_for_status()
    return r.json()

def encrypt_vault(payload, passphrase):
    if len(passphrase) < 20:
        raise ValueError("VIP_VAULT_PASSPHRASE must contain at least 20 characters")
    salt = os.urandom(16)
    nonce = os.urandom(12)
    key = PBKDF2HMAC(
        algorithm=hashes.SHA256(), length=32, salt=salt,
        iterations=VAULT_KDF_ITERATIONS
    ).derive(passphrase.encode("utf-8"))
    plaintext = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    ciphertext = AESGCM(key).encrypt(nonce, plaintext, None)
    encode = lambda value: base64.b64encode(value).decode("ascii")
    return {
        "version": 1,
        "algorithm": "AES-256-GCM",
        "kdf": "PBKDF2-SHA256",
        "iterations": VAULT_KDF_ITERATIONS,
        "salt": encode(salt),
        "nonce": encode(nonce),
        "ciphertext": encode(ciphertext)
    }

def validate_progressions(label, standings, rank_progression, points_progression, gw_points_progression, current_gw, start_event=1):
    if not isinstance(start_event, int) or not 1 <= start_event <= current_gw:
        raise ValueError(f"{label} has an invalid start event")
    team_totals = {item["team"]: item["total"] for item in standings}
    expected_teams = set(team_totals)
    for name, series_map in (
        ("rank", rank_progression),
        ("points", points_progression),
        ("GW points", gw_points_progression)
    ):
        if set(series_map) != expected_teams:
            raise ValueError(f"{label} {name} progression team keys do not match standings")
        for team, values in series_map.items():
            if len(values) != current_gw or not all(isinstance(value, (int, float)) for value in values):
                raise ValueError(f"{label} {name} progression has invalid values for {team}")

    for item in standings:
        team = item["team"]
        total = item["total"]
        cumulative = points_progression[team]
        weekly = gw_points_progression[team]
        baseline = cumulative[start_event - 2] if start_event > 1 else 0
        expected_league_total = cumulative[-1] - baseline if cumulative else None
        weekly_league_total = sum(weekly[start_event - 1:])
        expected_turn2_total = sum(weekly[10:min(19, current_gw)])
        if (not cumulative or total != cumulative[-1]
                or item.get("league_total") != expected_league_total
                or weekly_league_total != expected_league_total
                or item.get("turn2_pts") != expected_turn2_total):
            raise ValueError(f"{label} season, league-start, or Turn 2 totals do not reconcile for {team}")

def validate_output(output, private_payload):
    required_public = (
        "updated_at", "current_gw", "next_gw", "gw_headers", "league_124",
        "league_124_squads", "rank_progression", "points_progression",
        "gw_points_progression", "fixtures", "market_players", "watchdog",
        "dream_team", "captaincy"
    )
    missing = [key for key in required_public if key not in output]
    if missing:
        raise ValueError(f"Missing public data fields: {', '.join(missing)}")
    if not isinstance(output["current_gw"], int) or not isinstance(output["next_gw"], int):
        raise ValueError("Current and next gameweek must be integers")
    if not output["league_124"] or len(output["league_124_squads"]) != len(output["league_124"]):
        raise ValueError("League 124 standings and squads are empty or incomplete")
    if len(output["gw_headers"]) != 5 or len(output["market_players"]) < 35:
        raise ValueError("Upcoming fixture headers or market player list are incomplete")

    fixtures = output["fixtures"]
    fixture_teams = [fixture.get("short") for fixture in fixtures]
    if len(fixtures) != 20 or len(set(fixture_teams)) != 20:
        raise ValueError("Fixture table must contain 20 distinct clubs")
    if any(len(fixture.get("matches", [])) != 5 for fixture in fixtures):
        raise ValueError("Each club must have five upcoming fixtures")

    validate_progressions(
        "124+", output["league_124"], output["rank_progression"],
        output["points_progression"], output["gw_points_progression"], output["current_gw"],
        output.get("league_124_start_event", 1)
    )

    timestamp = datetime.strptime(output["updated_at"], "%Y-%m-%d %H:%M UTC").replace(tzinfo=timezone.utc)
    age_seconds = (datetime.now(timezone.utc) - timestamp).total_seconds()
    if age_seconds < -300 or age_seconds > 24 * 60 * 60:
        raise ValueError("Generated data timestamp is in the future or older than 24 hours")

    required_private = (
        "vip_vault", "league_ioc", "league_ioc_squads", "ioc_turn1_awards",
        "ioc_rank_progression", "ioc_points_progression", "ioc_gw_points_progression"
    )
    if any(key not in private_payload for key in required_private):
        raise ValueError("Private payload is missing required Vault fields")
    if len(private_payload["vip_vault"].get("squad", [])) != 15:
        raise ValueError("VIP Vault must contain a 15-player squad")
    validate_progressions(
        "IOC", private_payload["league_ioc"], private_payload["ioc_rank_progression"],
        private_payload["ioc_points_progression"], private_payload["ioc_gw_points_progression"],
        output["current_gw"], private_payload.get("league_ioc_start_event", 1)
    )

    forbidden = required_private
    if any(key in output for key in forbidden):
        raise ValueError("Private Vault fields must never be written in clear text")

def main():
    print("Fetching FPL bootstrap-static...")
    bs = fetch_json("bootstrap-static/")
    elements = bs['elements']
    el_map = {e['id']: e for e in elements}
    teams_short = {t['id']: t['short_name'] for t in bs['teams']}
    teams_name = {t['id']: t['name'] for t in bs['teams']}

    # Determine current and next GW
    events = bs['events']
    cur_ev_obj = next((e for e in events if e.get('is_current')), None)
    current_gw = cur_ev_obj['id'] if cur_ev_obj else 10
    is_gw_finalized = bool(cur_ev_obj.get('data_checked')) if cur_ev_obj else True
    next_gw_obj = next((e for e in events if e.get('is_next')), None)
    next_gw = next_gw_obj['id'] if next_gw_obj else current_gw + 1
    next_deadline = next_gw_obj.get('deadline_time', '2026-11-21T11:00:00Z') if next_gw_obj else '2026-11-21T11:00:00Z'
    gw_range = list(range(next_gw, min(next_gw + 5, 39)))

    # 1.5 Fetch GW live points & fixtures for current_gw (for accurate Auto-Sub resolution)
    print(f"Fetching event/{current_gw}/live/...")
    live_res = fetch_json(f"event/{current_gw}/live/")
    live_stats_map = {e['id']: e['stats'] for e in live_res.get('elements', [])}
    live_pts_map = {eid: st.get('total_points', 0) for eid, st in live_stats_map.items()}

    cur_gw_fixtures = fetch_json(f"fixtures/?event={current_gw}")
    team_played_map = {}
    for fx in cur_gw_fixtures:
        played_flag = bool(fx.get('started') or fx.get('finished') or fx.get('finished_provisional'))
        team_played_map[fx['team_h']] = team_played_map.get(fx['team_h'], False) or played_flag
        team_played_map[fx['team_a']] = team_played_map.get(fx['team_a'], False) or played_flag

    def compute_autosub_gross(raw_picks, active_chip):
        items = []
        for pk in sorted(raw_picks, key=lambda x: x['position']):
            eid = pk['element']
            el = el_map[eid]
            st = live_stats_map.get(eid, {})
            mins = st.get('minutes', 0)
            pts = st.get('total_points', 0)
            played = team_played_map.get(el['team'], True)
            items.append({
                'id': eid,
                'pos': el['element_type'],
                'mins': mins,
                'pts': pts,
                'dnp': (played and mins == 0),
                'is_cap': pk.get('is_captain', False),
                'is_vc': pk.get('is_vice_captain', False),
            })
        cap = next((x for x in items if x['is_cap']), None)
        vc = next((x for x in items if x['is_vc']), None)
        eff_cap = vc if (cap and cap['dnp'] and vc and not vc['dnp']) else (None if (cap and cap['dnp']) else cap)
        if active_chip == 'bboost':
            tot = sum(x['pts'] for x in items)
            if eff_cap:
                tot += eff_cap['pts']
            return tot
        xi = items[:11]
        bench = items[11:]
        if xi[0]['dnp'] and bench and not bench[0]['dnp']:
            xi[0] = bench[0]
        for b in bench[1:]:
            if b['dnp']:
                continue
            for idx in range(1, 11):
                if not xi[idx]['dnp']:
                    continue
                test_xi = xi[:idx] + [b] + xi[idx + 1:]
                if (
                    sum(1 for x in test_xi if x['pos'] == 2) >= 3
                    and sum(1 for x in test_xi if x['pos'] == 3) >= 2
                    and sum(1 for x in test_xi if x['pos'] == 4) >= 1
                ):
                    xi[idx] = b
                    break
        cap_mult = 3 if active_chip == '3xc' else 2
        tot = sum(x['pts'] for x in xi)
        if eff_cap and any(x['id'] == eff_cap['id'] for x in xi):
            tot += eff_cap['pts'] * (cap_mult - 1)
        return tot

    def fmt_dt(p):
        xg = float(p.get('expected_goals') or 0)
        xa = float(p.get('expected_assists') or 0)
        mins = p.get('minutes') or 0
        xgi_90 = round(((xg + xa) / mins) * 90, 2) if mins > 0 else 0.0
        return {
            "id": p['id'],
            "name": p['web_name'],
            "team": teams_short[p['team']],
            "cost": round(p['now_cost'] / 10, 1),
            "pts": p['total_points'],
            "gw_pts": live_pts_map.get(p['id'], 0),
            "form": float(p.get('form') or 0),
            "xgi_90": xgi_90,
            "ict": float(p.get('ict_index') or 0),
            "selected_by": float(p.get('selected_by_percent') or 0)
        }

    # 1. TEAM TOP STARS (for fixture strategy)
    team_stars = {}
    for t_id in teams_short:
        t_players = sorted([e for e in elements if e['team'] == t_id], key=lambda x: x['total_points'], reverse=True)
        team_stars[t_id] = ", ".join([f"{p['web_name']} ({p['total_points']}đ)" for p in t_players[:2]])

    # 2. FIXTURES HEATMAP (20 TEAMS, NEXT 5 GWs)
    print(f"Fetching fixtures for GW{gw_range[0]}-GW{gw_range[-1]}...")
    all_fixtures = []
    for gw in gw_range:
        all_fixtures.extend(fetch_json(f"fixtures/?event={gw}"))

    team_fdr = {t_id: {} for t_id in teams_short}
    for fix in all_fixtures:
        gw = fix['event']
        h_id = fix['team_h']
        a_id = fix['team_a']
        team_fdr[h_id][f"gw{gw}"] = {"opp": f"{teams_short[a_id]} (H)", "diff": fix['team_h_difficulty']}
        team_fdr[a_id][f"gw{gw}"] = {"opp": f"{teams_short[h_id]} (A)", "diff": fix['team_a_difficulty']}

    fixtures_table = []
    for t_id, data in team_fdr.items():
        diffs = [data.get(f"gw{g}", {}).get("diff", 3) for g in gw_range]
        avg_val = round(sum(diffs) / len(diffs), 1) if diffs else 3.0
        if avg_val <= 2.2:
            label = "Cực Mềm"
        elif avg_val <= 2.5:
            label = "Rất Mềm"
        elif avg_val <= 2.8:
            label = "Khá Mềm"
        elif avg_val <= 3.1:
            label = "Cân Não"
        else:
            label = "Xương Xẩu"

        row = {
            "id": t_id,
            "team": teams_name[t_id],
            "short": teams_short[t_id],
            "avg": avg_val,
            "avg_label": f"{avg_val} ({label})",
            "strat": f"Ngôi sao: {team_stars.get(t_id, '-')}",
            "matches": [data.get(f"gw{g}", {"opp": "-", "diff": 3}) for g in gw_range]
        }
        fixtures_table.append(row)

    fixtures_table.sort(key=lambda x: x["avg"])
    team_fdr_next = {row['short']: row['matches'][0]['diff'] for row in fixtures_table}
    team_opp_next = {row['short']: row['matches'][0]['opp'] for row in fixtures_table}

    # 3. MARKET PLAYERS (TOP 35 SCORERS)
    top_players = sorted(elements, key=lambda x: x['total_points'], reverse=True)[:35]
    market_players = []
    pos_map = {1: "GKP", 2: "DEF", 3: "MID", 4: "FWD"}

    for p in top_players:
        pos_str = pos_map[p['element_type']]
        cost = round(p['now_cost'] / 10, 1)
        pts = p['total_points']
        form = float(p.get('form') or 0)
        xg = float(p.get('expected_goals') or 0)
        xa = float(p.get('expected_assists') or 0)
        mins = p.get('minutes') or 0
        xgi_90 = round(((xg + xa) / mins) * 90, 2) if mins > 0 else 0.0
        starts = p.get('starts') or 0
        avg_minutes_per_start = round(mins / starts, 1) if starts > 0 else 0.0
        xg90 = float(p.get('expected_goals_per_90') or 0)
        xa90 = float(p.get('expected_assists_per_90') or 0)
        defcon90 = float(p.get('defensive_contribution_per_90') or 0)
        official_xp_next = float(p.get('ep_next') or 0)
        next_team = teams_short[p['team']]
        val_per_m = round(pts / cost, 2) if cost > 0 else 0.0
        ict = float(p.get('ict_index') or 0)
        selected = float(p.get('selected_by_percent') or 0)

        if pts >= 65:
            tag = "👑 Vua Điểm Số"
        elif xgi_90 >= 0.55 and pos_str in ("MID", "FWD"):
            tag = "🔥 Máy Cày xGI"
        elif val_per_m >= 10.0:
            tag = "💎 Giá Siêu Hời"
        else:
            tag = "⭐ Trụ Cột Ổn Định"

        market_players.append({
            "id": p['id'],
            "name": p['web_name'],
            "team": teams_short[p['team']],
            "pos": pos_str,
            "cost": cost,
            "pts": pts,
            "form": form,
            "xgi_90": xgi_90,
            "xg_90": xg90,
            "xa_90": xa90,
            "defcon_90": defcon90,
            "avg_minutes_per_start": avg_minutes_per_start,
            "official_xp_next": official_xp_next,
            "chance_next": p.get('chance_of_playing_next_round'),
            "status": p.get('status', 'u'),
            "next_opp": team_opp_next.get(next_team, '-'),
            "fixture_difficulty": team_fdr_next.get(next_team, 3),
            "ict": ict,
            "value": val_per_m,
            "selected_by": selected,
            "news": p.get('news', ''),
            "tag": tag
        })

    # 4. TRANSFER WATCHDOG (REAL TRANSFERS IN / OUT)
    top_in = sorted(elements, key=lambda x: x.get('transfers_in_event', 0), reverse=True)[:3]
    top_out = sorted(elements, key=lambda x: x.get('transfers_out_event', 0), reverse=True)[:3]

    watchdog = {
        "rising": [
            {
                "name": p['web_name'],
                "team": teams_short[p['team']],
                "cost": round(p['now_cost'] / 10, 1),
                "net_transfers": f"+{p.get('transfers_in_event', 0):,}",
                "pts": p['total_points']
            } for p in top_in
        ],
        "falling": [
            {
                "name": p['web_name'],
                "team": teams_short[p['team']],
                "cost": round(p['now_cost'] / 10, 1),
                "net_transfers": f"-{p.get('transfers_out_event', 0):,}",
                "pts": p['total_points']
            } for p in top_out
        ]
    }

    # 5. DREAM TEAM (OVERALL TURN 1 OPTIMAL 3-4-3)
    gks = sorted([e for e in elements if e['element_type'] == 1], key=lambda x: x['total_points'], reverse=True)
    defs = sorted([e for e in elements if e['element_type'] == 2], key=lambda x: x['total_points'], reverse=True)
    mids = sorted([e for e in elements if e['element_type'] == 3], key=lambda x: x['total_points'], reverse=True)
    fwds = sorted([e for e in elements if e['element_type'] == 4], key=lambda x: x['total_points'], reverse=True)

    dream_team = {
        "gk": fmt_dt(gks[0]),
        "defs": [fmt_dt(d) for d in defs[:3]],
        "mids": [fmt_dt(m) for m in mids[:4]],
        "fwds": [fmt_dt(f) for f in fwds[:3]],
        "bench": [
            {"pos": "GKP", **fmt_dt(gks[1])},
            {"pos": "DEF", **fmt_dt(defs[3])},
            {"pos": "DEF", **fmt_dt(defs[4])},
            {"pos": "FWD", **fmt_dt(fwds[3])}
        ]
    }
    dream_team["total_pts"] = (
        dream_team["gk"]["pts"]
        + sum(x["pts"] for x in dream_team["defs"])
        + sum(x["pts"] for x in dream_team["mids"])
        + sum(x["pts"] for x in dream_team["fwds"])
    )

    # 6. LEAGUE 124+ | NÁT & RANK PROGRESSION
    print("Fetching League 124+ & histories...")
    l124_res = fetch_json(f"leagues-classic/{LEAGUE_124_ID}/standings/")
    l124_start_event = l124_res.get('league', {}).get('start_event', 1)
    l124_standings = []
    l124_squads = {}
    histories = {}
    gw_histories = {}

    for s in l124_res['standings']['results']:
        eid = s['entry']
        hist = fetch_json(f"entry/{eid}/history/")
        picks_res = fetch_json(f"entry/{eid}/event/{current_gw}/picks/")
        
        raw_picks = picks_res.get('picks', [])
        active_chip = picks_res.get('active_chip')
        squad_starting = {'GKP': [], 'DEF': [], 'MID': [], 'FWD': []}
        squad_bench = []
        for pk in raw_picks:
            el = el_map[pk['element']]
            p_pos = pos_map[el['element_type']]
            p_obj = fmt_dt(el)
            p_obj['pos'] = p_pos
            p_obj['is_captain'] = pk['is_captain']
            p_obj['is_vc'] = pk['is_vice_captain']
            p_obj['multiplier'] = pk['multiplier']
            # Effective GW points including multiplier (unless bench)
            p_obj['eff_gw_pts'] = p_obj['gw_pts'] * (pk['multiplier'] if pk['multiplier'] > 0 else 1)
            if pk['position'] <= 11:
                squad_starting[p_pos].append(p_obj)
            else:
                squad_bench.append(p_obj)

        l124_squads[s['entry_name']] = {
            "manager": s['player_name'],
            "gw_pts": s['event_total'],
            "active_chip": active_chip,
            "starting": squad_starting,
            "bench": squad_bench
        }
        raw_chips = hist.get('chips', [])
        chips = [f"{c['name'].upper()}(GW{c['event']})" for c in raw_chips]
        used_chip_keys = {c['name'] for c in raw_chips if c['event'] <= 19}
        
        cur_list = hist.get('current', [])
        gw_totals = {h['event']: h['total_points'] for h in cur_list}
        gw_nets = {h['event']: h['points'] - h['event_transfers_cost'] for h in cur_list}
        prior_league_events = [h for h in cur_list if h['event'] < l124_start_event]
        league_baseline = max(prior_league_events, key=lambda h: h['event'])['total_points'] if prior_league_events else 0

        eh_cur = picks_res.get('entry_history', {})
        cur_hit = eh_cur.get('event_transfers_cost', 0)
        if not is_gw_finalized:
            live_gross = compute_autosub_gross(raw_picks, active_chip)
            live_net = live_gross - cur_hit
            prev_list = [h for h in cur_list if h['event'] < current_gw]
            prev_total = prev_list[-1]['total_points'] if prev_list else 0
            eff_gw_pts = live_net
            eff_total = prev_total + live_net
            league_total = eff_total - league_baseline
            gw_totals[current_gw] = eff_total
            gw_nets[current_gw] = live_net
            t2_pts = sum((h['points'] - h['event_transfers_cost']) for h in prev_list if 11 <= h['event'] <= 19) + (live_net if 11 <= current_gw <= 19 else 0)
        else:
            eff_gw_pts = gw_nets.get(current_gw, s['event_total'])
            eff_total = cur_list[-1]['total_points'] if cur_list else s['total'] + league_baseline
            league_total = s['total']
            t2_pts = sum((h['points'] - h['event_transfers_cost']) for h in cur_list if 11 <= h['event'] <= 19)

        l124_squads[s['entry_name']]['gw_pts'] = eff_gw_pts
        histories[eid] = gw_totals
        gw_histories[eid] = gw_nets

        # Turn 1 stats (GW1 - GW10)
        t1_list = [h for h in cur_list if h['event'] <= 10]
        best_gw_item = max(t1_list, key=lambda x: x['points'] - x['event_transfers_cost']) if t1_list else {'points': 0, 'event': 0, 'event_transfers_cost': 0}
        worst_gw_item = min(t1_list, key=lambda x: x['points'] - x['event_transfers_cost']) if t1_list else {'points': 0, 'event': 0, 'event_transfers_cost': 0}
        bench_wasted = sum(h.get('points_on_bench', 0) for h in cur_list)
        total_hits = sum(h.get('event_transfers_cost', 0) for h in cur_list)
        last_val = round(cur_list[-1].get('value', 1000) / 10, 1) if cur_list else 100.0

        l124_standings.append({
            "entry": eid,
            "rank": s['rank'],
            "team": s['entry_name'],
            "manager": s['player_name'],
            "gw_pts": eff_gw_pts,
            "total": eff_total,
            "league_total": league_total,
            "turn2_pts": t2_pts,
            "chips": chips,
            "chips_map": {
                "wc": "wildcard" in used_chip_keys,
                "tc": "3xc" in used_chip_keys,
                "bb": "bboost" in used_chip_keys,
                "fh": "freehit" in used_chip_keys
            },
            "best_gw": best_gw_item['points'] - best_gw_item['event_transfers_cost'],
            "best_gw_num": best_gw_item['event'],
            "worst_gw": worst_gw_item['points'] - worst_gw_item['event_transfers_cost'],
            "worst_gw_num": worst_gw_item['event'],
            "bench_wasted": bench_wasted,
            "total_hits": total_hits,
            "team_value": last_val
        })

    l124_standings.sort(key=lambda x: (x['total'], x['league_total']), reverse=True)
    for idx_r, item in enumerate(l124_standings, 1):
        item['rank'] = idx_r

    leader_pts = l124_standings[0]['total'] if l124_standings else 0
    last_pts = min(x['total'] for x in l124_standings) if l124_standings else 0

    for item in l124_standings:
        item["gap_leader"] = item["total"] - leader_pts
        item["is_last"] = (item["total"] == last_pts)

    # Turn 1 Superlatives / Awards
    top_gw_king = max(l124_standings, key=lambda x: x['best_gw'])
    worst_gw_king = min(l124_standings, key=lambda x: x['worst_gw'])
    bench_king = max(l124_standings, key=lambda x: x['bench_wasted'])
    hit_king = max(l124_standings, key=lambda x: x['total_hits'])
    richest_club = max(l124_standings, key=lambda x: x['team_value'])

    turn1_awards = {
        "best_gw": {"team": top_gw_king['team'], "manager": top_gw_king['manager'], "val": f"{top_gw_king['best_gw']}đ (GW{top_gw_king['best_gw_num']})"},
        "worst_gw": {"team": worst_gw_king['team'], "manager": worst_gw_king['manager'], "val": f"{worst_gw_king['worst_gw']}đ (GW{worst_gw_king['worst_gw_num']})"},
        "bench_king": {"team": bench_king['team'], "manager": bench_king['manager'], "val": f"{bench_king['bench_wasted']}đ"},
        "hit_king": {"team": hit_king['team'], "manager": hit_king['manager'], "val": f"-{hit_king['total_hits']}đ"},
        "richest": {"team": richest_club['team'], "manager": richest_club['manager'], "val": f"£{richest_club['team_value']}m"}
    }

    # Rank & Points progression for GW1 to current_gw
    rank_prog = {item['team']: [] for item in l124_standings}
    points_prog = {item['team']: [] for item in l124_standings}
    gw_points_prog = {item['team']: [] for item in l124_standings}
    for gw in range(1, current_gw + 1):
        sorted_eids = sorted(histories.keys(), key=lambda eid: histories[eid].get(gw, 0), reverse=True)
        for idx, eid in enumerate(sorted_eids):
            t_name = next(x['team'] for x in l124_standings if x['entry'] == eid)
            rank_prog[t_name].append(idx + 1)
            points_prog[t_name].append(histories[eid].get(gw, 0))
            gw_points_prog[t_name].append(gw_histories[eid].get(gw, 0))

    # 7. LEAGUE IOC_124 (FULL ANALYTICS FOR STANDALONE IOC PAGE & VIP VAULT)
    print("Fetching League IOC_124 & full histories...")
    ioc_res = fetch_json(f"leagues-classic/{LEAGUE_IOC_ID}/standings/")
    ioc_start_event = ioc_res.get('league', {}).get('start_event', 1)
    ioc_standings = []
    ioc_squads = {}
    ioc_histories = {}
    ioc_gw_histories = {}

    for s in ioc_res['standings']['results']:
        eid = s['entry']
        hist = fetch_json(f"entry/{eid}/history/")
        picks_res = fetch_json(f"entry/{eid}/event/{current_gw}/picks/")

        raw_picks = picks_res.get('picks', [])
        active_chip = picks_res.get('active_chip')
        squad_starting = {'GKP': [], 'DEF': [], 'MID': [], 'FWD': []}
        squad_bench = []
        for pk in raw_picks:
            el = el_map[pk['element']]
            p_pos = pos_map[el['element_type']]
            p_obj = fmt_dt(el)
            p_obj['pos'] = p_pos
            p_obj['is_captain'] = pk['is_captain']
            p_obj['is_vc'] = pk['is_vice_captain']
            p_obj['multiplier'] = pk['multiplier']
            p_obj['eff_gw_pts'] = p_obj['gw_pts'] * (pk['multiplier'] if pk['multiplier'] > 0 else 1)
            if pk['position'] <= 11:
                squad_starting[p_pos].append(p_obj)
            else:
                squad_bench.append(p_obj)

        ioc_squads[s['entry_name']] = {
            "manager": s['player_name'],
            "gw_pts": s['event_total'],
            "active_chip": active_chip,
            "starting": squad_starting,
            "bench": squad_bench
        }

        raw_chips = hist.get('chips', [])
        chips = [f"{c['name'].upper()}(GW{c['event']})" for c in raw_chips]
        used_chip_keys = {c['name'] for c in raw_chips if c['event'] <= 19}

        cur_list = hist.get('current', [])
        gw_totals = {h['event']: h['total_points'] for h in cur_list}
        gw_nets = {h['event']: h['points'] - h['event_transfers_cost'] for h in cur_list}
        prior_league_events = [h for h in cur_list if h['event'] < ioc_start_event]
        league_baseline = max(prior_league_events, key=lambda h: h['event'])['total_points'] if prior_league_events else 0

        eh_cur = picks_res.get('entry_history', {})
        cur_hit = eh_cur.get('event_transfers_cost', 0)
        if not is_gw_finalized:
            live_gross = compute_autosub_gross(raw_picks, active_chip)
            live_net = live_gross - cur_hit
            prev_list = [h for h in cur_list if h['event'] < current_gw]
            prev_total = prev_list[-1]['total_points'] if prev_list else 0
            eff_gw_pts = live_net
            eff_total = prev_total + live_net
            league_total = eff_total - league_baseline
            gw_totals[current_gw] = eff_total
            gw_nets[current_gw] = live_net
            t2_pts = sum((h['points'] - h['event_transfers_cost']) for h in prev_list if 11 <= h['event'] <= 19) + (live_net if 11 <= current_gw <= 19 else 0)
        else:
            eff_gw_pts = gw_nets.get(current_gw, s['event_total'])
            eff_total = cur_list[-1]['total_points'] if cur_list else s['total'] + league_baseline
            league_total = s['total']
            t2_pts = sum((h['points'] - h['event_transfers_cost']) for h in cur_list if 11 <= h['event'] <= 19)

        ioc_squads[s['entry_name']]['gw_pts'] = eff_gw_pts
        ioc_histories[eid] = gw_totals
        ioc_gw_histories[eid] = gw_nets

        t1_list = [h for h in cur_list if h['event'] <= 10]
        best_gw_item = max(t1_list, key=lambda x: x['points'] - x['event_transfers_cost']) if t1_list else {'points': 0, 'event': 0, 'event_transfers_cost': 0}
        worst_gw_item = min(t1_list, key=lambda x: x['points'] - x['event_transfers_cost']) if t1_list else {'points': 0, 'event': 0, 'event_transfers_cost': 0}
        bench_wasted = sum(h.get('points_on_bench', 0) for h in cur_list)
        total_hits = sum(h.get('event_transfers_cost', 0) for h in cur_list)
        last_val = round(cur_list[-1].get('value', 1000) / 10, 1) if cur_list else 100.0

        ioc_standings.append({
            "entry": eid,
            "rank": s['rank'],
            "team": s['entry_name'],
            "manager": s['player_name'],
            "gw_pts": eff_gw_pts,
            "total": eff_total,
            "league_total": league_total,
            "turn2_pts": t2_pts,
            "chips": chips,
            "chips_map": {
                "wc": "wildcard" in used_chip_keys,
                "tc": "3xc" in used_chip_keys,
                "bb": "bboost" in used_chip_keys,
                "fh": "freehit" in used_chip_keys
            },
            "best_gw": best_gw_item['points'] - best_gw_item['event_transfers_cost'],
            "best_gw_num": best_gw_item['event'],
            "worst_gw": worst_gw_item['points'] - worst_gw_item['event_transfers_cost'],
            "worst_gw_num": worst_gw_item['event'],
            "bench_wasted": bench_wasted,
            "total_hits": total_hits,
            "team_value": last_val
        })

    ioc_standings.sort(key=lambda x: (x['total'], x['league_total']), reverse=True)
    for idx_r, item in enumerate(ioc_standings, 1):
        item['rank'] = idx_r

    ioc_leader_pts = ioc_standings[0]['total'] if ioc_standings else 0
    ioc_last_pts = min(x['total'] for x in ioc_standings) if ioc_standings else 0
    for item in ioc_standings:
        item["gap_leader"] = item["total"] - ioc_leader_pts
        item["is_last"] = (item["total"] == ioc_last_pts)

    ioc_top_gw = max(ioc_standings, key=lambda x: x['best_gw'])
    ioc_worst_gw = min(ioc_standings, key=lambda x: x['worst_gw'])
    ioc_bench_king = max(ioc_standings, key=lambda x: x['bench_wasted'])
    ioc_hit_king = max(ioc_standings, key=lambda x: x['total_hits'])
    ioc_richest = max(ioc_standings, key=lambda x: x['team_value'])

    ioc_turn1_awards = {
        "best_gw": {"team": ioc_top_gw['team'], "manager": ioc_top_gw['manager'], "val": f"{ioc_top_gw['best_gw']}đ (GW{ioc_top_gw['best_gw_num']})"},
        "worst_gw": {"team": ioc_worst_gw['team'], "manager": ioc_worst_gw['manager'], "val": f"{ioc_worst_gw['worst_gw']}đ (GW{ioc_worst_gw['worst_gw_num']})"},
        "bench_king": {"team": ioc_bench_king['team'], "manager": ioc_bench_king['manager'], "val": f"{ioc_bench_king['bench_wasted']}đ"},
        "hit_king": {"team": ioc_hit_king['team'], "manager": ioc_hit_king['manager'], "val": f"-{ioc_hit_king['total_hits']}đ"},
        "richest": {"team": ioc_richest['team'], "manager": ioc_richest['manager'], "val": f"£{ioc_richest['team_value']}m"}
    }

    ioc_rank_prog = {item['team']: [] for item in ioc_standings}
    ioc_points_prog = {item['team']: [] for item in ioc_standings}
    ioc_gw_points_prog = {item['team']: [] for item in ioc_standings}
    for gw in range(1, current_gw + 1):
        sorted_eids = sorted(ioc_histories.keys(), key=lambda eid: ioc_histories[eid].get(gw, 0), reverse=True)
        for idx, eid in enumerate(sorted_eids):
            t_name = next(x['team'] for x in ioc_standings if x['entry'] == eid)
            ioc_rank_prog[t_name].append(idx + 1)
            ioc_points_prog[t_name].append(ioc_histories[eid].get(gw, 0))
            ioc_gw_points_prog[t_name].append(ioc_gw_histories[eid].get(gw, 0))

    # 8. CAPTAINCY INDEX (FOR NEXT GW)
    # Build top 4 candidates from real active players with upcoming easy fixtures
    cap_candidates = [p for p in market_players if p['pos'] in ('MID', 'FWD') and p['pts'] >= 50]
    cap_candidates.sort(key=lambda p: (p['official_xp_next'], p['xgi_90']), reverse=True)
    captaincy = cap_candidates[:4]

    # 9. MY PRIVATE INTEL (FOR VIP VAULT ONLY)
    print("Fetching Can VIP private picks...")
    my_entry = fetch_json(f"entry/{MY_TEAM_ID}/")
    my_picks_res = fetch_json(f"entry/{MY_TEAM_ID}/event/{current_gw}/picks/")
    my_hist = fetch_json(f"entry/{MY_TEAM_ID}/history/")
    
    used_chips = [c['name'] for c in my_hist.get('chips', [])]
    phase1_chips = [
        {"name": "Wildcard 1", "key": "wildcard", "used": "wildcard" in used_chips},
        {"name": "Triple Captain 1", "key": "3xc", "used": "3xc" in used_chips},
        {"name": "Bench Boost 1", "key": "bboost", "used": "bboost" in used_chips},
        {"name": "Free Hit 1", "key": "freehit", "used": "freehit" in used_chips}
    ]

    my_squad = []
    for pick in my_picks_res.get('picks', []):
        el = el_map[pick['element']]
        my_squad.append({
            "pos_slot": pick['position'],
            "pos": pos_map[el['element_type']],
            "name": el['web_name'],
            "team": teams_short[el['team']],
            "cost": round(el['now_cost'] / 10, 1),
            "pts": el['total_points'],
            "is_captain": pick['is_captain'],
            "is_vc": pick['is_vice_captain'],
            "is_bench": pick['position'] > 11
        })

    # Calculate bank & FT from entry history
    last_gw_hist = my_hist.get('current', [])[-1] if my_hist.get('current') else {}
    bank_itb = round(last_gw_hist.get('bank', 28) / 10, 1)

    can_vip_entry = next((x for x in l124_standings if x['entry'] == MY_TEAM_ID), None)
    vip_gap = can_vip_entry['gap_leader'] if can_vip_entry else -27

    vip_vault = {
        "team_name": my_entry.get('name', 'Cận VIP'),
        "manager": f"{my_entry.get('player_first_name', 'Trung')} {my_entry.get('player_last_name', 'TíT')}",
        "total_points": my_entry.get('summary_overall_points', 578),
        "overall_rank": my_entry.get('summary_overall_rank', 3985485),
        "gap_to_leader": vip_gap,
        "leader_name": l124_standings[0]['team'] if l124_standings else "Bao Bui",
        "leader_pts": leader_pts,
        "bank_itb": bank_itb,
        "phase1_chips": phase1_chips,
        "squad": my_squad
    }

    private_payload = {
        "vip_vault": vip_vault,
        "league_ioc": ioc_standings,
        "league_ioc_start_event": ioc_start_event,
        "league_ioc_squads": ioc_squads,
        "ioc_turn1_awards": ioc_turn1_awards,
        "ioc_rank_progression": ioc_rank_prog,
        "ioc_points_progression": ioc_points_prog,
        "ioc_gw_points_progression": ioc_gw_points_prog
    }

    output = {
        "updated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
        "current_gw": current_gw,
        "next_gw": next_gw,
        "next_deadline": next_deadline,
        "league_124_start_event": l124_start_event,
        "gw_headers": [f"GW{g}" for g in gw_range],
        "league_124": l124_standings,
        "league_124_squads": l124_squads,
        "turn1_awards": turn1_awards,
        "rank_progression": rank_prog,
        "points_progression": points_prog,
        "gw_points_progression": gw_points_prog,
        "fixtures": fixtures_table,
        "market_players": market_players,
        "watchdog": watchdog,
        "dream_team": dream_team,
        "captaincy": captaincy
    }

    vault_passphrase = os.environ.get("VIP_VAULT_PASSPHRASE", "")
    if vault_passphrase:
        output["vip_vault_encrypted"] = encrypt_vault(private_payload, vault_passphrase)
    else:
        print("VIP Vault omitted: VIP_VAULT_PASSPHRASE is not configured")

    validate_output(output, private_payload)

    out_path = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data.json")
    temp_fd, temp_path = tempfile.mkstemp(prefix=".data-", suffix=".tmp", dir=os.path.dirname(out_path))
    with os.fdopen(temp_fd, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
        f.flush()
        os.fsync(f.fileno())
    os.replace(temp_path, out_path)

    print(f"SUCCESS: Generated {out_path} ({len(fixtures_table)} teams, {len(market_players)} players)")

if __name__ == "__main__":
    main()
