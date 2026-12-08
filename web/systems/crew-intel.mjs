// Rockstar-style Crew Intel Dossier, Tension Radar, and Auto-Tracked Night Hustles.
// Strictly uses h(), textContent, and replaceChildren.

import { h, avatar, groupLabel, moodEmoji, personOf } from './ui-kit.mjs';

export function computeHeatStars(view) {
  const heat = Number(view?.world?.houseHeat ?? 0);
  const drama = Number(view?.world?.drama ?? 0);
  let stars = heat >= 80 ? 5 : heat >= 62 ? 4 : heat >= 44 ? 3 : heat >= 24 ? 2 : heat >= 10 ? 1 : 0;
  if (drama >= 75 && stars < 4) stars = Math.min(4, stars + 1);
  return stars;
}

export function createCrewIntel({ getView, onPickPerson, onLaunchHeatCheck, toast } = {}) {
  const sessionEvents = new Set(); // 'heat_check_win' | 'snap_posted' | 'minigame_played'
  const unlocked = new Set();
  const seenHustleKey = { playerId: null };
  let activeTab = 'hustles'; // 'hustles' | 'dossier' | 'radar'
  let modal = null;
  let bodyEl = null;
  let tabBtns = [];

  function evaluate(view) {
    if (!view) return { done: 0, total: 6, list: [], badge: '0/6' };
    if (view.player?.id && view.player.id !== seenHustleKey.playerId) {
      seenHustleKey.playerId = view.player.id;
      unlocked.clear();
      sessionEvents.clear();
    }
    const w = view.world ?? {};
    const humans = (view.cast ?? []).filter((c) => !c.isPlayer && !c.isPet);
    const trustedCount = humans.filter((c) => (c.rel?.trust ?? 0) >= 65).length;
    const heatStars = computeHeatStars(view);
    const list = [
      {
        id: 'crowd_igniter',
        title: 'Crowd Igniter',
        desc: 'Push house party energy to 70 or higher.',
        done: Number(w.partyEnergy ?? 0) >= 70,
        progress: `${Math.round(Number(w.partyEnergy ?? 0))}/70`,
      },
      {
        id: 'smooth_operator',
        title: 'Smooth Operator',
        desc: 'Win a timed Bluff, Stunt, or Leak Heat Check.',
        done: sessionEvents.has('heat_check_win'),
        progress: sessionEvents.has('heat_check_win') ? 'Done' : 'Open Heat Check',
      },
      {
        id: 'pap_shot',
        title: 'Pap Shot',
        desc: 'Capture and post a live 3D Snap to Feed or Stories.',
        done: sessionEvents.has('snap_posted'),
        progress: sessionEvents.has('snap_posted') ? 'Done' : 'Tap Snap',
      },
      {
        id: 'inner_circle',
        title: 'Inner Circle',
        desc: 'Earn Trust 65+ with at least two crew members.',
        done: trustedCount >= 2,
        progress: `${Math.min(2, trustedCount)}/2`,
      },
      {
        id: 'walk_the_wire',
        title: 'Walk the Wire',
        desc: 'Push Heat to 3+ Wanted Stars without getting shut down.',
        done: heatStars >= 3,
        progress: `${heatStars}/3 Stars`,
      },
      {
        id: 'house_legend',
        title: 'House Legend',
        desc: 'Step up to the Beer Pong table or DJ Booth once.',
        done: sessionEvents.has('minigame_played'),
        progress: sessionEvents.has('minigame_played') ? 'Done' : 'Play Mini',
      },
    ];

    for (const item of list) {
      if (item.done && !unlocked.has(item.id)) {
        unlocked.add(item.id);
        toast?.(`🏆 HUSTLE COMPLETE: ${item.title}`);
      }
    }
    if (modal) renderBody(view, list);
    const done = list.filter((i) => i.done).length;
    return { done, total: list.length, list, badge: `${done}/${list.length}` };
  }

  function recordEvent(kind) {
    if (!kind) return null;
    sessionEvents.add(kind);
    return evaluate(getView?.() ?? null);
  }

  function renderBody(view, listPre = null) {
    if (!bodyEl) return;
    const v = view ?? getView?.() ?? null;
    for (const b of tabBtns) b.classList.toggle('is-on', b.dataset.intelTab === activeTab);

    if (!v) {
      bodyEl.replaceChildren(h('p', { class: 'ks-hint' }, 'Start a night at Knight House first.'));
      return;
    }

    if (activeTab === 'hustles') {
      const hustles = listPre ?? evaluate(v).list;
      bodyEl.replaceChildren(h('div', { class: 'kh-intel-list' }, hustles.map((item) => h('div', {
        class: ['kh-intel-row', item.done ? 'is-done' : ''],
      },
      h('span', { class: 'kh-intel-check' }, item.done ? '🏆' : '○'),
      h('div', { class: 'kh-intel-meta' },
        h('div', { class: 'kh-intel-name' }, item.title),
        h('div', { class: 'kh-intel-sub' }, item.desc)),
      h('span', { class: ['ks-chip', item.done ? 'ks-chip-teal' : ''] }, item.progress)))));
      return;
    }

    if (activeTab === 'dossier') {
      const presentSet = new Set(v.scenario?.present ?? []);
      const cast = (v.cast ?? [])
        .filter((c) => !c.isPlayer && !c.isPet)
        .sort((a, b) => {
          const ap = presentSet.has(a.id) ? 1 : 0;
          const bp = presentSet.has(b.id) ? 1 : 0;
          if (ap !== bp) return bp - ap;
          return ((b.rel?.trust ?? 50) + (b.rel?.tension ?? 0)) - ((a.rel?.trust ?? 50) + (a.rel?.tension ?? 0));
        });

      bodyEl.replaceChildren(h('div', { class: 'kh-intel-grid' }, cast.map((c) => {
        const trust = Math.round(c.rel?.trust ?? 50);
        const tension = Math.round(c.rel?.tension ?? 0);
        const status = c.rel?.status && c.rel.status !== 'none' ? c.rel.status : null;
        return h('div', { class: 'kh-intel-card' },
          h('div', { class: 'kh-intel-card-top' },
            avatar(c, { size: 42 }),
            h('div', { class: 'kh-intel-meta' },
              h('div', { class: 'kh-intel-name' }, c.displayName ?? c.name, c.mood ? ` ${moodEmoji(c.mood)}` : ''),
              h('div', { class: 'kh-intel-sub' }, groupLabel(v, c.group), c.isResident ? ' · Resident' : '', presentSet.has(c.id) ? ' · Here' : '')),
            status ? h('span', { class: 'ks-chip ks-chip-pink' }, status) : null),
          h('div', { class: 'kh-intel-bars' },
            h('div', { class: 'kh-intel-bar' }, h('span', null, `Trust ${trust}`), h('div', { class: 'ks-social-track' }, h('i', { style: { width: `${Math.min(100, trust)}%`, background: 'var(--kh-teal)' } }))),
            h('div', { class: 'kh-intel-bar' }, h('span', null, `Tension ${tension}`), h('div', { class: 'ks-social-track' }, h('i', { style: { width: `${Math.min(100, tension)}%`, background: 'var(--kh-pink)' } })))),
          h('button', {
            class: 'ks-btn ks-btn-small ks-btn-ghost',
            type: 'button',
            on: {
              click: () => {
                close();
                onPickPerson?.(c.id);
              },
            },
          }, 'Interact / Talk'));
      })));
      return;
    }

    // Radar tab
    const stars = computeHeatStars(v);
    const heat = Math.round(Number(v.world?.houseHeat ?? 0));
    const drama = Math.round(Number(v.world?.drama ?? 0));
    const pairs = [...(v.cast ?? [])]
      .filter((c) => !c.isPlayer && !c.isPet && (c.rel?.tension ?? 0) >= 15)
      .sort((a, b) => (b.rel?.tension ?? 0) - (a.rel?.tension ?? 0))
      .slice(0, 5);
    const couples = (v.couples ?? []).slice(0, 6);

    bodyEl.replaceChildren(
      h('div', { class: ['kh-radar-heat', stars >= 3 ? 'is-hot' : ''] },
        h('div', null,
          h('div', { class: 'kh-hc-kicker' }, stars >= 3 ? '🚨 SHERIFF CRUISER PATROL ACTIVE IN 3D' : 'STREET WATCH'),
          h('div', { class: 'kh-intel-name' }, `${'★'.repeat(stars)}${'☆'.repeat(5 - stars)} · Heat ${heat}/100 · Drama ${drama}/100`)),
        h('button', {
          class: 'ks-btn ks-btn-primary ks-btn-small',
          type: 'button',
          on: {
            click: () => {
              close();
              onLaunchHeatCheck?.();
            },
          },
        }, '⚡ Heat Check')),
      h('div', { class: 'kh-intel-section' }, 'High-Friction Radar'),
      pairs.length
        ? h('div', { class: 'kh-intel-list' }, pairs.map((c) => h('div', { class: 'kh-intel-row' },
          avatar(c, { size: 30 }),
          h('div', { class: 'kh-intel-meta' },
            h('div', { class: 'kh-intel-name' }, c.displayName ?? c.name),
            h('div', { class: 'kh-intel-sub' }, `Tension ${Math.round(c.rel?.tension ?? 0)} · Trust ${Math.round(c.rel?.trust ?? 50)}`)),
          h('button', {
            class: 'ks-btn ks-btn-small ks-btn-ghost', type: 'button',
            on: { click: () => { close(); onPickPerson?.(c.id); } },
          }, 'Confront'))))
        : h('p', { class: 'ks-hint' }, 'No active player friction above 15 yet—push someone at a party.'),
      h('div', { class: 'kh-intel-section' }, 'Live Pairings & Beef'),
      couples.length
        ? h('div', { class: 'kh-intel-list' }, couples.map((c) => {
          const pa = personOf(v, c.a);
          const pb = personOf(v, c.b);
          return h('div', { class: 'kh-intel-row' },
            avatar(pa, { size: 26 }),
            avatar(pb, { size: 26 }),
            h('div', { class: 'kh-intel-meta' },
              h('div', { class: 'kh-intel-name' }, `${pa.displayName} × ${pb.displayName}`)),
            h('span', { class: 'ks-chip ks-chip-pink' }, c.status));
        }))
        : h('p', { class: 'ks-hint' }, 'No public pairings or beef logged yet tonight.'));
  }

  function close() {
    if (!modal) return;
    modal.remove();
    modal = null;
    bodyEl = null;
    tabBtns = [];
  }

  function open() {
    close();
    const tabs = [
      ['hustles', "Tonight's Hustles"],
      ['dossier', 'Crew Dossier'],
      ['radar', 'Tension Radar'],
    ];
    tabBtns = tabs.map(([id, label]) => h('button', {
      class: ['ks-cam-pill', id === activeTab ? 'is-on' : ''],
      type: 'button',
      data: { intelTab: id },
      on: {
        click: () => {
          activeTab = id;
          renderBody(getView?.() ?? null);
        },
      },
    }, label));

    bodyEl = h('div', { class: 'kh-intel-body' });
    modal = h('div', {
      class: 'kh-intel-modal',
      attrs: { role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Crew Intel & Side Hustles' },
      on: { click: (ev) => { if (ev.target === modal) close(); } },
    }, h('div', { class: 'kh-intel-dialog' },
      h('div', { class: 'kh-hc-top' },
        h('div', null,
          h('div', { class: 'kh-hc-kicker' }, 'EAST ORLANDO CREW NETWORK'),
          h('h2', { class: 'kh-hc-title' }, '🎯 Crew Intel & Side Hustles')),
        h('button', { class: 'ks-social-close', type: 'button', attrs: { 'aria-label': 'Close Intel' }, on: { click: () => close() } }, '✕')),
      h('div', { class: 'kh-hc-tabs' }, tabBtns),
      bodyEl));

    document.body.append(modal);
    renderBody(getView?.() ?? null);
    return modal;
  }

  return {
    evaluate,
    recordEvent,
    open,
    close,
    isOpen: () => Boolean(modal),
  };
}
